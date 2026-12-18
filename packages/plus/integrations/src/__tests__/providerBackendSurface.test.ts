import * as assert from 'node:assert/strict';
import type { CollectionMetadata } from '@gitkraken/provider-apis';
import { GitPullRequestMergeableState, GitPullRequestState } from '@gitkraken/provider-apis';
import { suite, test } from 'mocha';
import type { IssueShape } from '@gitlens/git/models/issue.js';
import type { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
} from '../constants.js';
import { AuthenticationError } from '../errors.js';
import { createIntegrationService as createIntegrationManager } from '../integrationService.js';
import type { GitHostIntegration } from '../models/gitHostIntegration.js';
import type { IntegrationResult } from '../models/publicIntegration.js';
import { PagingMode } from '../providers/metadata.js';
import type {
	ProviderIssue,
	ProviderOrganization,
	ProviderPullRequest,
	ProviderRepository,
} from '../providers/models.js';
import { IssueFilter, PullRequestFilter } from '../providers/models.js';
import { parseIssueTrackerPageCursor } from '../reads/cursors.js';
import { projectKey } from '../reads/hierarchy.utils.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { readProjectsOneByOne } from './projectReads.js';

/**
 * Verifies the IntegrationService ProviderBackend facade (#5438): page ↔ cursor round-trip, hasMore
 * derivation, neutral warning mapping (auth vs non-auth), and the org/project descriptor mapping.
 */

const repos = [{ namespace: 'octocat', name: 'hello' }];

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

function providerPr(id: string, overrides?: Partial<ProviderPullRequest>): ProviderPullRequest {
	return {
		id: id,
		number: Number(id),
		title: `PR ${id}`,
		description: `Body of PR ${id}`,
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
		...overrides,
	};
}

function providerIssue(id: string): ProviderIssue {
	return {
		id: id,
		number: id,
		title: `Issue ${id}`,
		url: `https://github.com/o/r/issues/${id}`,
		createdDate: new Date(0),
		updatedDate: new Date(0),
		closedDate: null,
		author: { id: 'a', name: 'A', avatarUrl: null, url: null },
		assignees: [],
		labels: [],
	} as unknown as ProviderIssue;
}

function searchPullRequest(id: string, state: 'open' | 'closed' | 'merged'): PullRequest {
	return {
		type: 'pullrequest',
		id: id,
		nodeId: `node-${id}`,
		title: `PR ${id}`,
		body: `Body of PR ${id}`,
		url: `https://example.com/pull/${id}`,
		state: state === 'open' ? 'opened' : state,
		createdDate: new Date('2024-01-01T00:00:00Z'),
		updatedDate: new Date('2024-01-02T00:00:00Z'),
		closedDate: state === 'open' ? undefined : new Date('2024-01-03T00:00:00Z'),
		mergedDate: state === 'merged' ? new Date('2024-01-03T00:00:00Z') : undefined,
		author: { id: 'me', name: 'me', username: 'me', avatarUrl: '', url: 'https://example.com/me' },
		refs: {
			base: { owner: 'octocat', repo: 'hello', sha: 'base' },
			head: { owner: 'octocat', repo: 'hello', sha: 'head', url: 'https://example.com/head' },
			isCrossRepository: false,
		},
		reviewRequests: [],
		latestReviews: [],
		assignees: [],
		commentsCount: 0,
		thumbsUpCount: 0,
		additions: 1,
		deletions: 1,
		isDraft: false,
		provider: { id: 'github', name: 'GitHub', domain: 'github.com', icon: 'github' },
	} as unknown as PullRequest;
}

const authError = new AuthenticationError(
	{
		providerId: GitCloudHostIntegrationId.GitHub,
		microHash: undefined,
		cloud: true,
		type: 'oauth',
		scopes: ['repo'],
	},
	'auth failed',
);

suite('ProviderBackend surface facade (#5438)', () => {
	test('listPullRequestsPage drains cursor-only hosts to the requested page', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const firstPagePr = providerPr('1');
		const secondPagePrs = [providerPr('2'), providerPr('3')];
		let capturedCursor: string | undefined;
		let page = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: (_t: unknown, _r: unknown, opts: { cursor?: string }) => {
				capturedCursor = opts.cursor;
				page += 1;
				// Second page has no more data; the opaque cursor from the first page is threaded to advance.
				return Promise.resolve({
					values: page === 1 ? [firstPagePr] : secondPagePrs,
					paging: {
						more: page === 1,
						cursor: page === 1 ? JSON.stringify({ value: 'NEXT', type: 'cursor' }) : '{}',
					},
				} satisfies PagedResult<ProviderPullRequest>);
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 2,
		});

		assert.equal(
			capturedCursor,
			JSON.stringify({ value: 'NEXT', type: 'cursor' }),
			'page 2 advanced via the opaque cursor from page 1',
		);
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['2', '3'],
			'only the requested page is returned after draining',
		);
		assert.deepEqual(
			result.items.map(pr => pr.body),
			['Body of PR 2', 'Body of PR 3'],
			'the provider description survives the normalized PullRequestShape (#5549)',
		);
		assert.equal(result.page.currentPage, 2, 'currentPage reflects the requested page after draining');
		assert.equal(result.page.itemsPerPage, 2, 'itemsPerPage reflects the returned page after draining');
		assert.equal(result.hasMore, false, 'hasMore reflects the final page');
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listPullRequestsPage reports a failed cursor-drained page without returning the previous page', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => {
				calls += 1;
				if (calls === 2) return Promise.reject(authError);

				return Promise.resolve({
					values: [providerPr('1')],
					paging: { more: true, cursor: JSON.stringify({ value: 'NEXT', type: 'cursor' }) },
				} satisfies PagedResult<ProviderPullRequest>);
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 2,
		});

		assert.equal(calls, 2, 'the facade drains through the first-page cursor');
		assert.deepEqual(result.items, [], 'the failed requested page does not reuse page 1 items');
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.page.itemsPerPage, 0);
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].kind, 'auth');

		manager.dispose();
	});

	test('a page-type next cursor is threaded back as an opaque continuation', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () =>
				Promise.resolve({
					values: [],
					paging: { more: true, cursor: JSON.stringify({ value: 3, type: 'page' }) },
				} satisfies PagedResult<ProviderPullRequest>),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});
		assert.equal(result.hasMore, true);
		// A page/offset cursor is a valid opaque continuation and must be threaded back — reads with no
		// caller-visible page to increment (e.g. Bitbucket Server's account-wide PR read) rely on it, and
		// surfacing it never hurts a numbered-page consumer that ignores it.
		assert.equal(result.cursor, JSON.stringify({ value: 3, type: 'page' }), 'page-type cursor is surfaced');

		manager.dispose();
	});

	test('an auth failure becomes a neutral auth warning; the page fetchFailed is set', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => Promise.reject(authError),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});
		assert.equal(result.items.length, 0);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].providerId, GitCloudHostIntegrationId.GitHub);
		assert.equal(result.warnings[0].kind, 'auth');
		assert.equal(result.warnings[0].isAuth, true);
		assert.equal(result.fetchFailed, true, 'a hard read failure marks the page as fetchFailed');

		manager.dispose();
	});

	test('a generic failure becomes a non-auth warning', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => Promise.reject(new Error('rate boom')),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});
		assert.equal(result.warnings[0].kind, 'other');
		assert.equal(result.warnings[0].isAuth, false);

		manager.dispose();
	});

	test('a partial multi-repo result preserves items, emits a scope warning, and sets fetchFailed + truncation (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const pr = providerPr('1');
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			// A successful sibling repo returns a PR while another repo failed with auth: the SDK reports the
			// survivor's data plus a structured failure, not a thrown rejection.
			getPullRequestsForRepos: () =>
				Promise.resolve({
					values: [pr],
					paging: { more: false, cursor: '{}' },
					metadata: {
						completeness: 'partial',
						failures: [{ kind: 'authentication', scope: { repositoryId: 'octocat/broken' } }],
					},
				}),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});

		assert.equal(result.items.length, 1, 'the successful sibling PR survives the failed repo');
		assert.equal(result.items[0].id, '1', 'the surviving PR is normalized to the GitLens shape');
		assert.equal(result.fetchFailed, true, 'a structured failure means the collection is incomplete');
		assert.equal(result.page.truncated, true, 'partial completeness sets terminal truncation');
		assert.equal(result.warnings.length, 1, 'one scope-aware warning, no duplicate generic truncation warning');
		assert.equal(result.warnings[0].kind, 'auth');
		assert.equal(result.warnings[0].isAuth, true);
		assert.ok(
			result.warnings[0].message.includes('octocat/broken'),
			'the failed repository scope is named in the warning',
		);

		manager.dispose();
	});

	test('listPullRequestsPage uses GitHub account-wide closed/merged search and surfaces truncation warnings', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			gh as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);

		const seenStates: string[] = [];
		githubApi.searchMyPullRequestsPage = async (
			_provider: unknown,
			_token: unknown,
			options?: { state?: string },
		) => {
			seenStates.push(options?.state ?? 'open');
			return options?.state === 'closed'
				? { values: [searchPullRequest('1', 'closed')], hasMore: false, truncated: true }
				: { values: [searchPullRequest('2', 'merged')], hasMore: false, truncated: false };
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['closed', 'merged'],
		});

		assert.deepEqual(seenStates, ['closed', 'merged']);
		assert.equal(result.items.length, 2, 'closed and merged PRs survive the account-wide sweep');
		assert.deepEqual(
			result.items.map(pr => pr.body).sort(),
			['Body of PR 1', 'Body of PR 2'],
			'the search fragment body survives the per-state account-wide read (#5549)',
		);
		assert.equal(result.page.truncated, true, 'GitHub search truncation is surfaced on the page');
		assert.equal(result.warnings.length, 1, 'a generic truncation warning is emitted when no metadata explains it');
		assert.equal(result.warnings[0].kind, 'other');

		manager.dispose();
	});

	test('sweepClosedPullRequests preserves a successful GitHub state facet when its sibling fails', async () => {
		const manager = createIntegrationManager(createFakeRuntime());
		const github = await manager.get(GitCloudHostIntegrationId.GitHub);
		(github as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			github as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);
		githubApi.searchMyPullRequestsPage = (_provider: unknown, _token: unknown, options?: { state?: string }) =>
			options?.state === 'merged'
				? Promise.reject(authError)
				: Promise.resolve({
						values: [searchPullRequest('closed-survivor', 'closed')],
						hasMore: false,
						truncated: false,
					});

		const result = await manager.sweepClosedPullRequests({
			providerIds: [GitCloudHostIntegrationId.GitHub],
		});

		assert.deepEqual(
			result.items.map(pr => pr.id),
			['closed-survivor'],
		);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.page.truncated, true);
		assert.equal(result.page.allPages, false);
		assert.deepEqual(result.failedProviderIds, []);
		assert.deepEqual(result.incompleteProviderIds, [GitCloudHostIntegrationId.GitHub]);
		assert.ok(result.warnings.some(warning => warning.kind === 'auth'));
		manager.dispose();
	});

	test('GitLab account-wide PR facets preserve authored and reviewer siblings when assigned fails', async () => {
		const manager = createIntegrationManager(createFakeRuntime());
		const gitlab = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gitlab as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};
		(
			gitlab as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });
		stubApi(gitlab, {
			getGitLabPullRequestsForUserAssociation: (
				_t: unknown,
				_u: string,
				association: 'assigned' | 'authored' | 'reviewRequested',
			) => {
				if (association === 'assigned') {
					return Promise.reject(authError);
				}

				const id = association === 'authored' ? 'authored' : 'reviewer';
				return Promise.resolve({
					values: [providerPr(id)],
					paging: { cursor: '{}', more: false },
				});
			},
		});

		const result = await manager.sweepPullRequests({
			providerIds: [GitCloudHostIntegrationId.GitLab],
		});

		assert.deepEqual(result.items.map(pr => pr.id).sort(), ['authored', 'reviewer']);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.page.truncated, true);
		assert.deepEqual(result.failedProviderIds, []);
		assert.deepEqual(result.incompleteProviderIds, [GitCloudHostIntegrationId.GitLab]);
		assert.ok(result.warnings.some(warning => warning.kind === 'auth'));
		manager.dispose();
	});

	test('listPullRequestsPage drains account-wide cursors to page N and resolves authorship', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const author = {
			id: 'me',
			name: 'Me',
			email: null,
			username: 'me',
			avatarUrl: null,
			url: null,
		};
		const capturedCursors: Array<string | undefined> = [];
		(
			gh as unknown as {
				getMyPullRequestsForUserResult: (options?: {
					cursor?: string;
				}) => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = options => {
			capturedCursors.push(options?.cursor);
			const secondPage = options?.cursor != null;
			return Promise.resolve({
				value: {
					values: [
						providerPr(secondPage ? 'opaque-2' : 'opaque-1', {
							number: secondPage ? 102 : 101,
							author: author,
						}),
					],
					paging: secondPage
						? { more: false, cursor: '{}' }
						: { more: true, cursor: JSON.stringify({ value: 'next', type: 'cursor' }) },
				},
			});
		};
		(
			gh as unknown as {
				getCurrentAccount: () => Promise<{ id: string }>;
			}
		).getCurrentAccount = () => Promise.resolve({ id: 'me' });

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 2,
		});

		assert.deepEqual(capturedCursors, [undefined, JSON.stringify({ value: 'next', type: 'cursor' })]);
		assert.deepEqual(
			result.items.map(pr => ({ id: pr.id, number: pr.number, authoredByMe: pr.authoredByMe })),
			[{ id: 'opaque-2', number: 102, authoredByMe: true }],
		);
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.hasMore, false);

		manager.dispose();
	});

	test('listPullRequestsPage resolves account-wide GitHub authorship by login when the ids never can', async () => {
		// GitLens' own GitHub GraphQL client keys a row's author by login, while `getCurrentAccount` answers
		// GitHub's numeric database id — an id-only match always misses on this path, so this pins the
		// username fallback that resolves it instead.
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		(
			gh as unknown as {
				getMyPullRequestsForUserResult: () => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = () =>
			Promise.resolve({
				value: {
					values: [
						providerPr('mine', {
							number: 1,
							author: {
								id: 'eamodio',
								name: 'Eric Amodio',
								email: null,
								username: 'eamodio',
								avatarUrl: null,
								url: null,
							},
						}),
						providerPr('not-mine', {
							number: 2,
							author: {
								id: 'octocat',
								name: 'The Octocat',
								email: null,
								username: 'octocat',
								avatarUrl: null,
								url: null,
							},
						}),
					],
					paging: { more: false, cursor: '{}' },
				},
			});
		(gh as unknown as { getCurrentAccount: () => Promise<{ id: string; username: string }> }).getCurrentAccount =
			() => Promise.resolve({ id: '641685', username: 'eamodio' });

		const result = await manager.listPullRequestsPage({ providerId: GitCloudHostIntegrationId.GitHub });

		assert.deepEqual(
			result.items.map(pr => ({ id: pr.id, authoredByMe: pr.authoredByMe })),
			[
				{ id: 'mine', authoredByMe: true },
				{ id: 'not-mine', authoredByMe: false },
			],
		);

		manager.dispose();
	});

	test('listPullRequestsPage returns an empty account-wide page beyond the terminal cursor', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let calls = 0;
		(
			gh as unknown as {
				getMyPullRequestsForUserResult: () => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = () => {
			calls++;
			return Promise.resolve({
				value: {
					values: [providerPr('1')],
					paging: { more: false, cursor: '{}' },
				},
			});
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 2,
		});

		assert.equal(calls, 1, 'a terminal account-wide page is not re-fetched');
		assert.deepEqual(result.items, [], 'the terminal page is not reused as page 2');
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);

		manager.dispose();
	});

	test('connected Azure and Bitbucket accounts with no scopes return clean empty PR pages', async () => {
		for (const providerId of [
			GitCloudHostIntegrationId.AzureDevOps,
			GitCloudHostIntegrationId.Bitbucket,
		] as const) {
			const manager = createIntegrationManager(createFakeRuntime());
			const integration = await manager.get(providerId);
			(integration as unknown as { _session: ProviderAuthenticationSession })._session = {
				...primarySession(`${providerId}-token`),
				domain: providerId === GitCloudHostIntegrationId.AzureDevOps ? 'dev.azure.com' : 'bitbucket.org',
			};
			(
				integration as unknown as { getProviderCurrentAccount: () => Promise<{ id: string; username: string }> }
			).getProviderCurrentAccount = () => Promise.resolve({ id: 'me', username: 'me' });
			if (providerId === GitCloudHostIntegrationId.AzureDevOps) {
				(
					integration as unknown as { getProviderResourcesForUser: () => Promise<unknown[]> }
				).getProviderResourcesForUser = () => Promise.resolve([]);
			} else {
				(
					integration as unknown as {
						getProviderResourcesForCurrentUser: () => Promise<{ values: unknown[] }>;
					}
				).getProviderResourcesForCurrentUser = () => Promise.resolve({ values: [] });
			}

			const result = await manager.listPullRequestsPage({ providerId: providerId });
			assert.deepEqual(result.items, []);
			assert.equal(result.fetchFailed, undefined, `${providerId} reports an authoritative empty result`);
			assert.equal(result.page.truncated, undefined);
			assert.deepEqual(result.warnings, []);
			manager.dispose();
		}
	});

	test('listPullRequestsPage forwards the explicit account-wide reviewer option for Bitbucket (#5551)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		let capturedOptions: { state?: string[]; cursor?: string; includeReviewRequested?: boolean } | undefined;
		(
			bb as unknown as {
				getMyPullRequestsForUserResult: (options?: {
					state?: string[];
					cursor?: string;
					includeReviewRequested?: boolean;
				}) => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			}
		).getMyPullRequestsForUserResult = options => {
			capturedOptions = options;
			return Promise.resolve({
				value: {
					values: [providerPr('1')],
					paging: { more: false, cursor: '{}' },
				},
			});
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.Bitbucket,
			includeReviewRequested: true,
			states: ['open'],
		});

		assert.equal(capturedOptions?.includeReviewRequested, true, 'the seam opts into the reviewer slice');
		assert.deepEqual(capturedOptions?.state, ['open'], 'the requested states still reach the account-wide core');
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['1'],
			'the account-wide read still returns the provider PRs after enabling the reviewer slice',
		);
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listPullRequestsPage preserves GitHub account-wide per-state cursors', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			gh as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);

		const seen: { state?: string; cursor?: string }[] = [];
		githubApi.searchMyPullRequestsPage = async (
			_provider: unknown,
			_token: unknown,
			options?: { state?: string; cursor?: string },
		) => {
			seen.push({ state: options?.state, cursor: options?.cursor });
			if (options?.state === 'closed' && options.cursor == null) {
				return { values: [searchPullRequest('1', 'closed')], hasMore: true, cursor: 'closed-next' };
			}

			return {
				values: [
					options?.state === 'closed' ? searchPullRequest('3', 'closed') : searchPullRequest('2', 'merged'),
				],
				hasMore: false,
			};
		};

		const first = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['closed', 'merged'],
		});

		assert.equal(first.hasMore, true);
		assert.equal(typeof first.cursor, 'string');
		assert.deepEqual(JSON.parse(first.cursor ?? '{}'), { type: 'cursor', cursors: { closed: 'closed-next' } });

		const second = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['closed', 'merged'],
			cursor: first.cursor,
		});

		// The continuation page must only re-query the states still carrying a cursor. `merged` was exhausted
		// on the first page (no cursor in the bundle), so re-querying it would refetch PR '2' and duplicate it
		// in the sweep, which appends across pages without deduping.
		assert.deepEqual(seen, [
			{ state: 'closed', cursor: undefined },
			{ state: 'merged', cursor: undefined },
			{ state: 'closed', cursor: 'closed-next' },
		]);
		assert.deepEqual(
			second.items.map(pr => pr.id),
			['3'],
			'the continuation page returns only the closed PR, not the already-drained merged PR',
		);

		manager.dispose();
	});

	test('a malformed GitHub per-state cursor degrades to the first page instead of returning empty', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			gh as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);

		const seen: { state?: string; cursor?: string }[] = [];
		githubApi.searchMyPullRequestsPage = async (
			_provider: unknown,
			_token: unknown,
			options?: { state?: string; cursor?: string },
		) => {
			seen.push({ state: options?.state, cursor: options?.cursor });
			const state = options?.state === 'closed' ? 'closed' : 'merged';
			return {
				values: [searchPullRequest(state === 'closed' ? '1' : '2', state)],
				hasMore: false,
			};
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['closed', 'merged'],
			cursor: JSON.stringify({ type: 'cursor', cursors: 'not-an-object' }),
		});

		assert.deepEqual(seen, [
			{ state: 'closed', cursor: undefined },
			{ state: 'merged', cursor: undefined },
		]);
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['1', '2'],
			'the malformed continuation falls back to the first page rather than short-circuiting empty',
		);

		manager.dispose();
	});

	test('a mismatched GitHub per-state cursor degrades to the first page instead of returning empty', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			gh as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);

		const seen: { state?: string; cursor?: string }[] = [];
		githubApi.searchMyPullRequestsPage = async (
			_provider: unknown,
			_token: unknown,
			options?: { state?: string; cursor?: string },
		) => {
			seen.push({ state: options?.state, cursor: options?.cursor });
			return {
				values: [searchPullRequest('1', options?.state === 'open' ? 'open' : 'closed')],
				hasMore: false,
			};
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['open'],
			cursor: JSON.stringify({ type: 'cursor', cursors: { closed: 'closed-next' } }),
		});

		assert.deepEqual(seen, [{ state: 'open', cursor: undefined }]);
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['1'],
			'the mismatched continuation falls back to the first page rather than short-circuiting empty',
		);

		manager.dispose();
	});

	test('an empty-string GitHub per-state cursor degrades to the first page instead of being forwarded', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
		const githubApi = await (
			gh as unknown as {
				authenticationService: {
					apis: { github: Promise<Record<string, unknown> | undefined> };
				};
			}
		).authenticationService.apis.github;
		assert.ok(githubApi);

		const seen: { state?: string; cursor?: string }[] = [];
		githubApi.searchMyPullRequestsPage = async (
			_provider: unknown,
			_token: unknown,
			options?: { state?: string; cursor?: string },
		) => {
			seen.push({ state: options?.state, cursor: options?.cursor });
			return {
				values: [searchPullRequest('1', 'closed')],
				hasMore: false,
			};
		};

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			states: ['closed'],
			cursor: JSON.stringify({ type: 'cursor', cursors: { closed: '' } }),
		});

		assert.deepEqual(seen, [{ state: 'closed', cursor: undefined }]);
		assert.deepEqual(
			result.items.map(pr => pr.id),
			['1'],
		);

		manager.dispose();
	});

	test('listPullRequestsPage derives the self-managed GitHub Enterprise baseUrl for repo reads', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, 'ghe.example.com');
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			cloud: false,
			domain: 'ghe.example.com',
			protocol: 'https:',
		};

		let baseUrl: string | undefined;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: (_t: unknown, _r: unknown, opts: { baseUrl?: string }) => {
				baseUrl = opts.baseUrl;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		await manager.listPullRequestsPage({
			providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
			repos: repos,
		});

		assert.equal(baseUrl, 'https://ghe.example.com/api/v3');
		manager.dispose();
	});

	test('listIssuesPage derives the self-managed GitHub Enterprise baseUrl for repo reads', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, 'ghe.example.com');
		assert.ok(gh);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			cloud: false,
			domain: 'ghe.example.com',
			protocol: 'https:',
		};

		let baseUrl: string | undefined;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: (_t: unknown, _r: unknown, opts: { baseUrl?: string }) => {
				baseUrl = opts.baseUrl;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		await manager.listIssuesPage({
			providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
			repos: repos,
		});

		assert.equal(baseUrl, 'https://ghe.example.com/api/v3');
		manager.dispose();
	});

	test('unknown completeness with no failures truncates without fetchFailed (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const pr = providerPr('1');
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () =>
				Promise.resolve({
					values: [pr],
					paging: { more: false, cursor: '{}' },
					metadata: { completeness: 'unknown' },
				}),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});

		assert.equal(result.items.length, 1);
		assert.equal(result.items[0].id, '1');
		assert.equal(result.fetchFailed, undefined, 'unknown without a failure is not a fetch failure');
		assert.equal(result.page.truncated, true, 'unknown completeness still cannot claim a complete read');
		assert.equal(result.warnings.length, 1, 'a single generic incompleteness warning');
		assert.equal(result.warnings[0].kind, 'other');

		manager.dispose();
	});

	test('complete metadata leaves a normal paged result unchanged (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const pr = providerPr('1');
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () =>
				Promise.resolve({
					values: [pr],
					paging: { more: false, cursor: '{}' },
					metadata: { completeness: 'complete' },
				}),
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});

		assert.equal(result.items.length, 1);
		assert.equal(result.items[0].id, '1');
		assert.equal(result.fetchFailed, undefined);
		assert.equal(result.page.truncated, undefined, 'complete adds no truncation');
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listIssuesPage drains cursor-only hosts to the requested page', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let capturedCursor: string | undefined;
		let page = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: (_t: unknown, _r: unknown, opts: { cursor?: string }) => {
				capturedCursor = opts.cursor;
				page += 1;
				return Promise.resolve({
					values: page === 1 ? [providerIssue('7')] : [providerIssue('8'), providerIssue('9')],
					paging: {
						more: page === 1,
						cursor: page === 1 ? JSON.stringify({ value: 'NEXT', type: 'cursor' }) : '{}',
					},
				} satisfies PagedResult<ProviderIssue>);
			},
		});

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 2,
		});

		assert.equal(
			capturedCursor,
			JSON.stringify({ value: 'NEXT', type: 'cursor' }),
			'page 2 advanced via the opaque cursor from page 1',
		);
		assert.deepEqual(
			result.items.map(issue => issue.id),
			['8', '9'],
			'only the requested page is returned after draining',
		);
		assert.equal(result.page.currentPage, 2, 'currentPage reflects the requested page after draining');
		assert.equal(result.page.itemsPerPage, 2, 'itemsPerPage reflects the returned page after draining');
		assert.equal(result.hasMore, false, 'hasMore reflects the final page');
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listIssuesPage reports a failed cursor-drained page without returning the previous page', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: () => {
				calls += 1;
				if (calls === 2) return Promise.reject(authError);

				return Promise.resolve({
					values: [providerIssue('7')],
					paging: { more: true, cursor: JSON.stringify({ value: 'NEXT', type: 'cursor' }) },
				} satisfies PagedResult<ProviderIssue>);
			},
		});

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 2,
		});

		assert.equal(calls, 2, 'the facade drains through the first-page cursor');
		assert.deepEqual(result.items, [], 'the failed requested page does not reuse page 1 items');
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.page.itemsPerPage, 0);
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].kind, 'auth');

		manager.dispose();
	});

	test('listIssuesPage returns an empty requested repo page past the terminal cursor and preserves earlier truncation', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const seenCursors: Array<string | undefined> = [];
		let calls = 0;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: (_t: unknown, _r: unknown, opts: { cursor?: string }) => {
				seenCursors.push(opts.cursor);
				calls += 1;
				if (calls === 1) {
					return Promise.resolve({
						values: [providerIssue('7')],
						paging: {
							more: true,
							cursor: JSON.stringify({ value: 'NEXT', type: 'cursor' }),
							truncated: true,
						},
					} satisfies PagedResult<ProviderIssue>);
				}

				return Promise.resolve({
					values: [providerIssue('8')],
					paging: { more: false, cursor: '{}' },
				} satisfies PagedResult<ProviderIssue>);
			},
		});

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 3,
		});

		assert.deepEqual(seenCursors, [
			JSON.stringify({ value: 3, type: 'page' }),
			JSON.stringify({ value: 'NEXT', type: 'cursor' }),
		]);
		assert.deepEqual(result.items, [], 'the terminal repo page is not reused as page 3');
		assert.equal(result.page.currentPage, 3);
		assert.equal(result.page.truncated, true, 'earlier truncation survives the terminal-page miss');
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);

		manager.dispose();
	});

	test('listIssuesPage mirrors the page→cursor round-trip and warning mapping', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const issue = providerIssue('7');
		let capturedCursor: string | undefined;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: (_t: unknown, _r: unknown, opts: { cursor?: string }) => {
				capturedCursor = opts.cursor;
				return Promise.resolve({
					values: [issue],
					paging: { more: false, cursor: '{}' },
				} satisfies PagedResult<ProviderIssue>);
			},
		});

		const first = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub, repos: repos });
		assert.equal(capturedCursor, undefined, 'the first page needs no cursor — it is the read’s own position');
		assert.equal(first.items.length, 1, 'the repo-scoped issue is normalized and returned');
		assert.equal(first.items[0].id, '7');
		assert.equal(first.hasMore, false);
		assert.equal(first.cursor, undefined);

		// The requested page is still encoded as the page cursor the paging layer understands. This host is
		// cursor-only, so it ignores that cursor and answers with its (terminal) first page — which means page 4
		// does not exist, and is reported as an EMPTY page 4 rather than page 1's items relabeled. See
		// `ProviderPageInfo.currentPage`; `listPullRequestsPage` answers the identical input the same way.
		const beyond = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			page: 4,
		});
		assert.equal(capturedCursor, JSON.stringify({ value: 4, type: 'page' }));
		assert.deepEqual(beyond.items, [], "page 1's items are not served as page 4");
		assert.equal(beyond.page.currentPage, 4);
		assert.equal(beyond.hasMore, false);
		assert.equal(beyond.cursor, undefined);

		manager.dispose();
	});

	test('listIssuesPage repo-scoped truncation warning identifies an issue read, not a pull request read (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const issue = providerIssue('7');
		// A single-page repo-scoped read that can't confirm completeness sets `paging.truncated`. The facade
		// must surface it via the shared truncation-warning helper, which is also used by PR reads: the message
		// has to name the issue read, not mislabel it as a pull request read.
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: () =>
				Promise.resolve({
					values: [issue],
					paging: { more: false, cursor: '{}', truncated: true },
				} satisfies PagedResult<ProviderIssue>),
		});

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub, repos: repos });
		assert.equal(result.page.truncated, true, 'a repo-scoped read that signals truncation is reported truncated');
		const truncationWarning = result.warnings.find(w => /truncat/i.test(w.message));
		assert.ok(truncationWarning, 'a warning explains the read was truncated');
		assert.ok(
			truncationWarning.message.startsWith('Issue read'),
			'the warning names an issue read, not a pull request read',
		);
		// The facade proves "succeeded but incomplete" from its own paging state here rather than from SDK
		// metadata, so it must carry the same structured signal the SDK-derived path does — a consumer can't
		// be made to care which layer noticed. `recovery: 'none'`: a paged read has no budget to raise, so
		// there is nothing a consumer could call to get the rest.
		assert.deepEqual(truncationWarning.omission, { kind: 'pagination-incomplete', recovery: 'none' });
		assert.equal(result.fetchFailed ?? false, false, 'nothing failed; the read was capped');

		manager.dispose();
	});

	test('listIssuesPage with no repos reads the account-wide user issues core (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let reposCoreCalled = false;
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderIssuesPagingMode: () => PagingMode.Repos,
			getIssuesForRepos: () => {
				reposCoreCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});
		// The account-wide core returns normalized IssueShapes with a truncation flag; stub the truncation-aware
		// model hook the empty-repos path now uses.
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: () => Promise<
					IntegrationResult<{ values: IssueShape[]; truncated: boolean }>
				>;
			}
		).searchMyIssuesWithTruncationResult = () =>
			Promise.resolve({ value: { values: [{ id: 'mine' } as unknown as IssueShape], truncated: false } });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub });
		assert.equal(
			reposCoreCalled,
			false,
			'no repos → the repo-scoped core (which rejects empty input) is not called',
		);
		assert.equal(result.items.length, 1, 'account-wide user issues are returned');
		assert.equal(result.items[0].id, 'mine');

		manager.dispose();
	});

	test('a connected Azure account with no organizations returns a clean empty account-wide issue page', async () => {
		const manager = createIntegrationManager(createFakeRuntime());
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('azure-token'),
			domain: 'dev.azure.com',
		};
		(
			azure as unknown as { getProviderCurrentAccount: () => Promise<{ id: string; username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ id: 'me', username: 'me' });
		(azure as unknown as { getProviderResourcesForUser: () => Promise<unknown[]> }).getProviderResourcesForUser =
			() => Promise.resolve([]);

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.AzureDevOps,
		});

		assert.deepEqual(result.items, []);
		assert.equal(result.fetchFailed, undefined);
		assert.equal(result.page.truncated, undefined);
		assert.deepEqual(result.warnings, []);
		manager.dispose();
	});

	test('listIssuesPage account-wide reports truncated + a warning when the provider caps the search (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		// GitHub's search API has a provider ceiling even after cursor paging. When that ceiling is hit, the
		// facade must surface it as truncated + a warning, not a complete list.
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: () => Promise<
					IntegrationResult<{ values: IssueShape[]; truncated: boolean }>
				>;
			}
		).searchMyIssuesWithTruncationResult = () =>
			Promise.resolve({ value: { values: [{ id: 'mine' } as unknown as IssueShape], truncated: true } });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitHub });
		assert.equal(result.page.truncated, true, 'a capped account-wide read is reported truncated');
		assert.ok(
			result.warnings.some(w => /truncat/i.test(w.message)),
			'a warning explains the read was capped',
		);

		manager.dispose();
	});

	test('listIssuesPage advances GitHub account-wide cursors when the caller supplies only page N', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const capturedCursors: Array<string | undefined> = [];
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
						page: number;
						truncated: boolean;
					}>
				>;
			}
		).searchMyIssuesWithTruncationResult = (_resources, _cancellation, _connectionId, options) => {
			capturedCursors.push(options?.cursor);
			const secondPage = options?.cursor != null;
			return Promise.resolve({
				value: {
					values: [{ id: secondPage ? 'page-2' : 'page-1' } as unknown as IssueShape],
					cursor: secondPage ? undefined : 'account-wide-next',
					hasMore: !secondPage,
					page: secondPage ? 2 : 1,
					truncated: false,
				},
			});
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 2,
		});
		assert.deepEqual(capturedCursors, [undefined, 'account-wide-next']);
		assert.deepEqual(
			result.items.map(issue => issue.id),
			['page-2'],
		);
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.hasMore, false);

		manager.dispose();
	});

	test('listIssuesPage preserves prefix metadata when the requested account-wide page is beyond the terminal cursor', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const capturedCursors: Array<string | undefined> = [];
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
						page: number;
						truncated: boolean;
						metadata?: CollectionMetadata;
					}>
				>;
			}
		).searchMyIssuesWithTruncationResult = (_resources, _cancellation, _connectionId, options) => {
			capturedCursors.push(options?.cursor);
			const secondPage = options?.cursor != null;
			return Promise.resolve({
				value: {
					values: [{ id: secondPage ? 'page-2' : 'page-1' } as unknown as IssueShape],
					cursor: secondPage ? undefined : 'account-wide-next',
					hasMore: !secondPage,
					page: secondPage ? 2 : 1,
					truncated: false,
					metadata: secondPage
						? { completeness: 'complete' }
						: {
								completeness: 'partial',
								failures: [{ kind: 'authentication', scope: { repositoryId: 'octocat/broken' } }],
							},
				},
			});
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 3,
		});

		assert.deepEqual(capturedCursors, [undefined, 'account-wide-next']);
		assert.deepEqual(result.items, [], 'the terminal page is not reused as page 3');
		assert.equal(result.page.currentPage, 3);
		assert.equal(result.page.truncated, true, 'prefix incompleteness survives the terminal page');
		assert.equal(result.hasMore, false);
		assert.equal(result.cursor, undefined);
		assert.equal(result.fetchFailed, true, 'the prefix scope failure keeps the aggregate incomplete');
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].kind, 'auth');
		assert.match(result.warnings[0].message, /octocat\/broken/);

		manager.dispose();
	});

	test('listIssuesPage reads GitLab account-wide issues (assigned-to-me by default) instead of reporting unsupported (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let capturedScope: string | undefined;
		let capturedAssignee: string | undefined | 'unset' = 'unset';
		stubApi(gl, {
			getIssuesForCurrentUser: (_t: unknown, opts: { scope?: string; assigneeUsername?: string }) => {
				capturedScope = opts.scope;
				capturedAssignee = opts.assigneeUsername;
				return Promise.resolve({
					values: [
						{
							id: 'gl-1',
							number: '1',
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: false, cursor: '{}' },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(result.items.length, 1, 'GitLab account-wide issues are returned');
		assert.equal(
			result.warnings.some(w => /not supported/i.test(w.message)),
			false,
			'GitLab is no longer reported as unsupported for account-wide issues',
		);
		assert.equal(capturedScope, 'assigned_to_me', 'the default read is scoped to the current user');
		assert.equal(capturedAssignee, 'me', 'the assignee is the resolved current user');

		manager.dispose();
	});

	test('GitLab account-wide issue filters read each relationship separately and union them', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// The account-wide filter contract is a UNION (`authored ∪ assigned`), but GitLab's REST read composes
		// `assignee_username` and `author_username` as AND — one combined request would return only the issues the
		// user BOTH opened and is assigned to. So each relationship has to be its own read, merged by url.
		const calls: { scope?: string; assigneeUsername?: string; authorUsername?: string }[] = [];
		const issue = (id: string, url: string) =>
			({
				id: id,
				number: id,
				url: url,
				updatedDate: new Date(),
				labels: [],
				assignees: [],
			}) as unknown as ProviderIssue;
		stubApi(gl, {
			getIssuesForCurrentUser: (
				_t: unknown,
				opts: { scope?: string; assigneeUsername?: string; authorUsername?: string },
			) => {
				calls.push({
					scope: opts.scope,
					assigneeUsername: opts.assigneeUsername,
					authorUsername: opts.authorUsername,
				});
				// The two relationships overlap on `shared` — the union must not duplicate it.
				return Promise.resolve({
					values:
						opts.authorUsername != null
							? [
									issue('2', 'https://gitlab.com/o/r/-/issues/2'),
									issue('9', 'https://gitlab.com/o/r/-/issues/9'),
								]
							: [
									issue('1', 'https://gitlab.com/o/r/-/issues/1'),
									issue('9', 'https://gitlab.com/o/r/-/issues/9'),
								],
					paging: { more: false, cursor: '{}' },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			filters: [IssueFilter.Assignee, IssueFilter.Author],
		});

		assert.equal(calls.length, 2, 'one read per requested relationship, not one combined AND request');
		assert.deepEqual(
			calls[0],
			{ scope: 'assigned_to_me', assigneeUsername: 'me', authorUsername: undefined },
			'the assignee axis keeps the server-side user scoping',
		);
		assert.deepEqual(
			calls[1],
			{ scope: 'all', assigneeUsername: undefined, authorUsername: 'me' },
			'the author axis needs scope=all, or GitLab would intersect it with assigned-to-me',
		);
		assert.deepEqual(
			result.items.map(i => i.id).sort(),
			['1', '2', '9'],
			'the union is deduped by url, so the overlapping issue appears once',
		);

		manager.dispose();
	});

	test('listIssuesPage narrows GitLab account-wide to the author axis alone', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		const calls: { scope?: string; assigneeUsername?: string; authorUsername?: string }[] = [];
		stubApi(gl, {
			getIssuesForCurrentUser: (
				_t: unknown,
				opts: { scope?: string; assigneeUsername?: string; authorUsername?: string },
			) => {
				calls.push({
					scope: opts.scope,
					assigneeUsername: opts.assigneeUsername,
					authorUsername: opts.authorUsername,
				});
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			filters: [IssueFilter.Author],
		});

		assert.equal(calls.length, 1, 'narrowing to author drops the assignee read entirely');
		assert.deepEqual(calls[0], { scope: 'all', assigneeUsername: undefined, authorUsername: 'me' });

		manager.dispose();
	});

	test('listIssuesPage broadens GitLab account-wide to scope=all with no assignee when includeAllAssignees is set (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let capturedScope: string | undefined;
		let capturedAssignee: string | undefined | 'unset' = 'unset';
		let currentUserCalled = false;
		stubApi(gl, {
			getCurrentUser: () => {
				currentUserCalled = true;
				return Promise.resolve({ username: 'me', name: 'Me' });
			},
			getIssuesForCurrentUser: (_t: unknown, opts: { scope?: string; assigneeUsername?: string }) => {
				capturedScope = opts.scope;
				capturedAssignee = opts.assigneeUsername;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab, includeAllAssignees: true });
		assert.equal(capturedScope, 'all', 'includeAllAssignees broadens to every visible issue');
		assert.equal(capturedAssignee, undefined, 'the all-assignees read drops the per-user assignee filter');
		assert.equal(
			currentUserCalled,
			false,
			'no current-user lookup is needed when the read is not scoped to the user',
		);

		manager.dispose();
	});

	test('listIssuesPage reports GitLab account-wide truncation when the page backstop is hit (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// Every page reports another page, so the drain never terminates on its own and must stop at the backstop.
		let calls = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				calls++;
				return Promise.resolve({
					values: [
						{
							id: `gl-${calls}`,
							number: `${calls}`,
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: true, cursor: JSON.stringify({ value: calls, type: 'page' }) },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(result.page.truncated, true, 'an unbounded read is capped at the backstop and reported truncated');
		const warning = result.warnings.find(w => /truncat/i.test(w.message));
		assert.ok(warning, 'a warning explains the read was truncated');
		// Every page succeeded; the read stopped on its own. That is the omission, not a failure — and this
		// read exposes no page budget, so nothing the consumer can call returns the rest.
		assert.equal(result.fetchFailed ?? false, false);
		assert.deepEqual(warning.omission, { kind: 'pagination-incomplete', recovery: 'none' });

		manager.dispose();
	});

	test("a paged read retracts an earlier page's omission when a later page fails", async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// The paged reads walk to the requested page internally, so they have the same shape as a drain: an
		// omission raised while walking asserts the read succeeded, and a later page can falsify that.
		let calls = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				calls++;
				if (calls > 1) return Promise.reject(new Error('page 2 exploded'));

				return Promise.resolve({
					values: [
						{
							id: 'gl-1',
							number: '1',
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: true, cursor: JSON.stringify({ value: 2, type: 'page' }) },
					metadata: {
						completeness: 'partial',
						omissions: [{ kind: 'provider-limit', limit: 1000, totalCount: 1393 }],
					},
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab, page: 2 });
		assert.equal(result.fetchFailed, true);
		assert.ok(
			result.warnings.every(w => w.omission == null),
			'a failed paged read must retract the omission exactly as a drain does',
		);

		manager.dispose();
	});

	test('an account-wide read interrupted mid-drain reports the unread tail WITHOUT an omission', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// Page 1 succeeds and advertises more; page 2 fails. The tail is unread exactly as at the backstop, but
		// this request did NOT succeed — a retry may complete it, so the omission would tell the consumer the
		// opposite of the truth.
		let calls = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				calls++;
				if (calls > 1) return Promise.reject(new Error('upstream exploded'));

				return Promise.resolve({
					values: [
						{
							id: 'gl-1',
							number: '1',
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: true, cursor: JSON.stringify({ value: 1, type: 'page' }) },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(result.fetchFailed, true, 'a failed page makes the read a fetch failure');
		assert.ok(result.warnings.length > 0, 'the interruption is surfaced');
		assert.ok(
			result.warnings.every(w => w.omission == null),
			'no warning on a failed read may claim the request succeeded',
		);

		manager.dispose();
	});

	test('listIssuesPage marks GitLab account-wide reads truncated when the provider reports more but no usable cursor (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let calls = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				calls++;
				return Promise.resolve({
					values: [
						{
							id: 'gl-1',
							number: '1',
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: true, cursor: '{}' },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(calls, 1, 'the drain stops immediately when no usable continuation exists');
		assert.equal(result.page.truncated, true, 'more-without-cursor is treated as an incomplete read');

		manager.dispose();
	});

	test('listIssuesPage marks GitLab account-wide reads truncated when the cursor stalls (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let calls = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				calls++;
				return Promise.resolve({
					values: [
						{
							id: `gl-${calls}`,
							number: `${calls}`,
							url: `u-${calls}`,
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: true, cursor: JSON.stringify({ value: 2, type: 'page' }) },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(calls, 2, 'the drain stops when the provider repeats the same continuation');
		assert.equal(result.page.truncated, true, 'a stalled cursor is treated as an incomplete read');

		manager.dispose();
	});

	test('GitLab account-wide dedups by url, not the per-project issue number (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// Two issues from different projects share iid `1` (IssueShape.id === number === iid), plus a genuine
		// cross-page duplicate by url. Dedup must key on url so the distinct same-iid issues both survive and the
		// real duplicate collapses.
		const issue = (number: string, url: string) =>
			({
				id: `gid-${url}`,
				number: number,
				url: url,
				updatedDate: new Date(),
				labels: [],
				assignees: [],
			}) as unknown as ProviderIssue;
		let call = 0;
		stubApi(gl, {
			getIssuesForCurrentUser: () => {
				call++;
				return call === 1
					? Promise.resolve({
							values: [
								issue('1', 'https://gitlab.com/a/repo/-/issues/1'),
								issue('1', 'https://gitlab.com/b/repo/-/issues/1'),
							],
							paging: { more: true, cursor: JSON.stringify({ value: 2, type: 'page' }) },
						})
					: Promise.resolve({
							// Repeats the first issue's url (a cross-page duplicate) plus a new one.
							values: [
								issue('1', 'https://gitlab.com/a/repo/-/issues/1'),
								issue('7', 'https://gitlab.com/a/repo/-/issues/7'),
							],
							paging: { more: false, cursor: '{}' },
						});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		const urls = result.items.map(i => i.url).sort();
		assert.deepEqual(
			urls,
			[
				'https://gitlab.com/a/repo/-/issues/1',
				'https://gitlab.com/a/repo/-/issues/7',
				'https://gitlab.com/b/repo/-/issues/1',
			],
			'same-iid issues from different repos both survive; the cross-page url duplicate is collapsed',
		);

		manager.dispose();
	});

	test('GitLab account-wide keeps a successful relationship pass when another pass fails', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		stubApi(gl, {
			getIssuesForCurrentUser: (_t: unknown, options: { assigneeUsername?: string; authorUsername?: string }) => {
				if (options.authorUsername != null) {
					return Promise.reject(authError);
				}

				return Promise.resolve({
					values: [providerIssue('assigned')],
					paging: { more: false, cursor: '{}' },
				});
			},
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			filters: [IssueFilter.Assignee, IssueFilter.Author],
		});

		assert.deepEqual(
			result.items.map(issue => issue.id),
			['assigned'],
			'the assigned pass survives the authored pass failure',
		);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.page.truncated, true);
		assert.ok(result.warnings.some(warning => warning.kind === 'auth'));

		manager.dispose();
	});

	test('GitLab account-wide propagates a single-page SDK truncation signal (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		// A single page (no more pages) that the SDK flags as truncated (e.g. metadata incompleteness) must still
		// mark the read truncated — the backstop is not the only truncation source.
		stubApi(gl, {
			getIssuesForCurrentUser: () =>
				Promise.resolve({
					values: [
						{
							id: 'gl-1',
							number: '1',
							url: 'u',
							updatedDate: new Date(),
							labels: [],
							assignees: [],
						} as unknown as ProviderIssue,
					],
					paging: { more: false, cursor: '{}', truncated: true },
				}),
		});
		(
			gl as unknown as { getProviderCurrentAccount: () => Promise<{ username: string }> }
		).getProviderCurrentAccount = () => Promise.resolve({ username: 'me' });

		const result = await manager.listIssuesPage({ providerId: GitCloudHostIntegrationId.GitLab });
		assert.equal(result.items.length, 1, 'the page items still surface');
		assert.equal(result.page.truncated, true, 'the SDK truncation flag is propagated even without a backstop hit');

		manager.dispose();
	});

	test('listIssuesPage rejects GitHub account-wide includeAllAssignees instead of advertising an unsupported read (#5535)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let accountWideCalled = false;
		(
			gh as unknown as {
				searchProviderMyIssuesWithTruncation: (
					s: unknown,
					r: unknown,
					c: unknown,
					o?: { includeAllAssignees?: boolean },
				) => Promise<{ values: IssueShape[]; truncated: boolean }>;
			}
		).searchProviderMyIssuesWithTruncation = () => {
			accountWideCalled = true;
			return Promise.resolve({ values: [], truncated: false });
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			includeAllAssignees: true,
		});
		assert.equal(
			accountWideCalled,
			false,
			'the unsupported account-wide read is rejected before the provider call',
		);
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.some(w => /includeAllAssignees/i.test(w.message)));

		manager.dispose();
	});

	test('listRepos reports issue providers as unsupported on the git-host surface', async () => {
		const manager = createIntegrationManager(createFakeRuntime());

		const result = await manager.listRepos({ providerId: IssuesCloudHostIntegrationId.Jira });

		assert.equal(result.items.length, 0);
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.some(w => /repository discovery is not supported/i.test(w.message)));

		manager.dispose();
	});

	test('listPullRequestsPage reports issue providers as unsupported on the git-host surface', async () => {
		const manager = createIntegrationManager(createFakeRuntime());

		const result = await manager.listPullRequestsPage({ providerId: IssuesCloudHostIntegrationId.Linear });

		assert.equal(result.items.length, 0);
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.some(w => /pull request reads is not supported/i.test(w.message)));

		manager.dispose();
	});

	test('listIssuesPage reports issue providers as unsupported on the repo-issues surface', async () => {
		const manager = createIntegrationManager(createFakeRuntime());

		const result = await manager.listIssuesPage({ providerId: IssuesCloudHostIntegrationId.Trello });

		assert.equal(result.items.length, 0);
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.some(w => /repository issue reads is not supported/i.test(w.message)));

		manager.dispose();
	});

	test('listOrgs maps issue-tracker resource descriptors to the unified org shape', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);

		const resources: ResourceDescriptor[] = [
			{ key: 'k1', id: 'id1', name: 'Name1', url: 'https://linear.app/id1' },
			{ key: 'k2' }, // bare descriptor: id/name fall back to key, url synthesized to ''
		];
		(
			linear as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });

		const result = await manager.listOrgs({ providerId: IssuesCloudHostIntegrationId.Linear });
		assert.deepEqual(result.items, [
			{
				id: 'id1',
				providerId: IssuesCloudHostIntegrationId.Linear,
				name: 'Name1',
				url: 'https://linear.app/id1',
			},
			{ id: 'k2', providerId: IssuesCloudHostIntegrationId.Linear, name: 'k2', url: '' },
		]);
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listOrgs surfaces git-host collection metadata as warnings + fetchFailed (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		(
			bb as unknown as {
				getOrganizationsForUserResult: () => Promise<{
					value: { values: ProviderOrganization[]; metadata: { completeness: string; failures: unknown[] } };
				}>;
			}
		).getOrganizationsForUserResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'ws-1',
							providerId: GitCloudHostIntegrationId.Bitbucket,
							name: 'acme',
							url: 'https://bitbucket.org/acme',
						},
					],
					metadata: {
						completeness: 'partial',
						failures: [{ kind: 'authentication', scope: { resourceId: 'ws-bad' } }],
					},
				},
			});

		const result = await manager.listOrgs({ providerId: GitCloudHostIntegrationId.Bitbucket });
		assert.deepEqual(result.items, [
			{
				id: 'ws-1',
				providerId: GitCloudHostIntegrationId.Bitbucket,
				name: 'acme',
				url: 'https://bitbucket.org/acme',
			},
		]);
		assert.equal(result.fetchFailed, true, 'metadata failures mark the read incomplete');
		assert.ok(
			result.warnings.some(w => w.kind === 'auth'),
			'the scope failure is surfaced as an auth warning',
		);

		manager.dispose();
	});

	test('listOrgs marks a Bitbucket workspace-discovery backstop non-authoritative (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		// The workspace drain hit its page backstop (`paging.truncated`). The public flat hierarchy result has
		// no `page.truncated` field, so it must use `fetchFailed` as its structural non-authoritative signal
		// while preserving the workspaces that did return.
		stubApi(bb, {
			getBitbucketResourcesForCurrentUser: () =>
				Promise.resolve({
					values: [{ id: 'ws-1', slug: 'acme', name: 'Acme' }],
					paging: { cursor: '{}', more: false, truncated: true },
				}),
		});

		const result = await manager.listOrgs({ providerId: GitCloudHostIntegrationId.Bitbucket });
		assert.deepEqual(result.items, [
			{
				id: 'ws-1',
				providerId: GitCloudHostIntegrationId.Bitbucket,
				name: 'acme',
				url: 'https://bitbucket.org/acme',
			},
		]);
		assert.equal(result.fetchFailed, true, 'a truncated flat hierarchy result is non-authoritative');
		assert.ok(
			result.warnings.some(w => /incomplete|omitted|completeness/i.test(w.message)),
			'the truncation surfaces an incompleteness warning',
		);

		manager.dispose();
	});

	/**
	 * One truncated org listing must produce ONE warning. A Kepler field report (staging
	 * `0.8.1-staging.202608030759.g739dec3`, expired GitLab credentials) showed both an `auth` warning and a
	 * bare `kind: 'other'` "listing was truncated" one for the same expired credential: the first lit the
	 * reconnect prompt, the second lit a "this provider failed to load" banner offering a remedy that doesn't
	 * exist. Do not "restore" the second warning as a diagnostic improvement — it is unclassifiable on the wire.
	 */
	async function listTruncatedOrgs(metadata?: CollectionMetadata) {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		(
			bb as unknown as {
				getOrganizationsForUserResult: () => Promise<{
					value: { values: ProviderOrganization[]; truncated: boolean; metadata?: CollectionMetadata };
				}>;
			}
		).getOrganizationsForUserResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'ws-1',
							providerId: GitCloudHostIntegrationId.Bitbucket,
							name: 'acme',
							url: 'https://bitbucket.org/acme',
						},
					],
					truncated: true,
					metadata: metadata,
				},
			});

		try {
			return await manager.listOrgs({ providerId: GitCloudHostIntegrationId.Bitbucket });
		} finally {
			manager.dispose();
		}
	}

	/** {@link listTruncatedOrgs} for the git-host project tier, which owes the same one-cause-one-warning contract. */
	async function listTruncatedProjects(metadata?: CollectionMetadata) {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'dev.azure.com',
		};

		(
			azure as unknown as {
				getProjectsForOrgResult: () => Promise<{
					value: { values: ProviderOrganization[]; truncated: boolean; metadata?: CollectionMetadata };
				}>;
			}
		).getProjectsForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'p1',
							providerId: GitCloudHostIntegrationId.AzureDevOps,
							name: 'Proj',
							org: 'org',
							url: 'https://dev.azure.com/org/Proj',
						},
					],
					truncated: true,
					metadata: metadata,
				},
			});

		try {
			return await manager.listProjects({ providerId: GitCloudHostIntegrationId.AzureDevOps });
		} finally {
			manager.dispose();
		}
	}

	test('listOrgs does not restate a truncation the metadata already blamed on an expired credential', async () => {
		const result = await listTruncatedOrgs({
			completeness: 'partial',
			failures: [
				{
					kind: 'authentication',
					scope: { resourceId: 'ws-bad' },
					message: "Your 'bitbucket' credentials are either invalid or expired",
				},
			],
		});

		assert.equal(result.items.length, 1, 'the workspaces that did return are preserved');
		assert.equal(result.fetchFailed, true, 'a truncated flat hierarchy result is still non-authoritative');
		assert.equal(result.warnings.length, 1, 'one cause, one warning');
		assert.equal(result.warnings[0].kind, 'auth');
		assert.equal(result.warnings[0].isAuth, true);
		assert.equal(
			result.warnings.some(w => /truncat/i.test(w.message)),
			false,
			'the typed failure already explains the gap; a generic restatement reads as a second, unfixable failure',
		);
	});

	test('listOrgs still warns for a truncation nothing explained, now with the structured omission', async () => {
		const result = await listTruncatedOrgs();

		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1);
		assert.ok(
			result.warnings[0].message.startsWith('Organization read'),
			`unexpected wording: ${result.warnings[0].message}`,
		);
		// The whole point of routing through `truncationWarning`: a consumer reads "incomplete, and no fetch
		// returns the rest" off `omission` instead of guessing from a `kind: 'other'` message.
		assert.deepEqual(result.warnings[0].omission, { kind: 'pagination-incomplete', recovery: 'none' });
		assert.equal(result.warnings[0].isAuth, false);
	});

	test('listOrgs treats an omission-only metadata as an explanation too', async () => {
		const result = await listTruncatedOrgs({
			completeness: 'partial',
			omissions: [{ kind: 'provider-limit', limit: 1000, totalCount: 1393 }],
		});

		assert.equal(result.warnings.length, 1, 'the omission explains the incompleteness on its own');
		assert.equal(
			result.warnings.some(w => w.message.startsWith('Organization read')),
			false,
		);
		assert.equal(result.warnings[0].omission?.kind, 'provider-limit');
		// From `truncated`, not from the omission: an omission asserts the request succeeded, but this result
		// has no page object on which to carry incompleteness structurally.
		assert.equal(result.fetchFailed, true);
	});

	test('listProjects suppresses the same restatement on a git-host project read', async () => {
		const result = await listTruncatedProjects({
			completeness: 'partial',
			failures: [{ kind: 'authentication', scope: { projectId: 'p-bad' } }],
		});

		assert.equal(result.items.length, 1);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1, 'listProjects owes the same one-cause-one-warning contract');
		assert.equal(result.warnings[0].kind, 'auth');
		assert.equal(
			result.warnings.some(w => /truncat/i.test(w.message)),
			false,
		);
	});

	test('listOrgs/listProjects set fetchFailed (not just a warning) for an invalid connection (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);
		void linear;

		// An unresolved connectionId makes getIntegrationForRead return undefined — a broken connection, not an
		// empty account. Both list reads must surface fetchFailed alongside the no-connection warning so a
		// caller can tell them apart (parity with listRepos).
		(manager as unknown as { getIntegrationForRead: () => Promise<undefined> }).getIntegrationForRead = () =>
			Promise.resolve(undefined);

		const orgs = await manager.listOrgs({
			providerId: IssuesCloudHostIntegrationId.Linear,
			connectionId: 'ghost',
		});
		assert.equal(orgs.items.length, 0);
		assert.equal(orgs.fetchFailed, true, 'listOrgs reports fetchFailed for a broken connection');
		assert.ok(
			orgs.warnings.some(w => w.kind === 'no-connection'),
			'listOrgs still emits a no-connection warning',
		);

		const projects = await manager.listProjects({
			providerId: IssuesCloudHostIntegrationId.Linear,
			connectionId: 'ghost',
		});
		assert.equal(projects.items.length, 0);
		assert.equal(projects.fetchFailed, true, 'listProjects reports fetchFailed for a broken connection');
		assert.ok(
			projects.warnings.some(w => w.kind === 'no-connection'),
			'listProjects still emits a no-connection warning',
		);

		manager.dispose();
	});

	test('listOrgs/listProjects reject scoped selectors without a providerId', async () => {
		const manager = createIntegrationManager(createFakeRuntime());

		await assert.rejects(
			manager.listOrgs({ connectionId: 'secondary' } as any),
			(error: unknown) => error instanceof TypeError && error.message.includes('providerId'),
		);
		await assert.rejects(
			manager.listProjects({ domain: 'ghe.example.com' } as any),
			(error: unknown) => error instanceof TypeError && error.message.includes('providerId'),
		);

		manager.dispose();
	});

	test('blank explicit hierarchy selectors never fall back to a primary connection', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const github = await manager.get(GitCloudHostIntegrationId.GitHub);
		(github as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('primary');
		let cloudReads = 0;
		(
			github as unknown as { getOrganizationsForUserResult: () => Promise<{ value: { values: unknown[] } }> }
		).getOrganizationsForUserResult = () => {
			cloudReads++;
			return Promise.resolve({ value: { values: [] } });
		};

		const cloud = await manager.listOrgs({
			providerId: GitCloudHostIntegrationId.GitHub,
			connectionId: '   ',
		});
		assert.equal(cloudReads, 0);
		assert.equal(cloud.fetchFailed, true);
		assert.ok(cloud.warnings.some(warning => warning.kind === 'no-connection'));

		const enterprise = await manager.get(GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, 'ghe.example.com');
		assert.ok(enterprise);
		(enterprise as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('enterprise'),
			domain: 'ghe.example.com',
		};
		let enterpriseReads = 0;
		(
			enterprise as unknown as {
				getOrganizationsForUserResult: () => Promise<{ value: { values: unknown[] } }>;
			}
		).getOrganizationsForUserResult = () => {
			enterpriseReads++;
			return Promise.resolve({ value: { values: [] } });
		};

		const selfManaged = await manager.listOrgs({
			providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
			domain: '\t',
		});
		assert.equal(enterpriseReads, 0);
		assert.equal(selfManaged.fetchFailed, true);
		assert.ok(selfManaged.warnings.some(warning => warning.kind === 'no-connection'));

		manager.dispose();
	});

	test('listProjects maps issue-tracker projects for a single provider', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);

		(
			linear as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () =>
			Promise.resolve({ value: [{ key: 'linear-org', id: 'org-1', name: 'Linear Org' }] });

		(
			linear as unknown as {
				getProjectsForResourcesWithMetadataResult: (
					resources: ResourceDescriptor[],
				) => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = resources => {
			assert.deepEqual(resources, [{ key: 'linear-org', id: 'org-1', name: 'Linear Org' }]);
			return Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		};

		const result = await manager.listProjects({ providerId: IssuesCloudHostIntegrationId.Linear });
		assert.deepEqual(result.items, [
			{
				id: 'p1',
				providerId: IssuesCloudHostIntegrationId.Linear,
				name: 'Project One',
				org: 'Linear Org',
				orgId: 'org-1',
				url: '',
			},
		]);

		manager.dispose();
	});

	test('listProjects does not synthesize a parent org for Trello boards, which are already the project scope', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const trello = await manager.get(IssuesCloudHostIntegrationId.Trello);

		const boards: ResourceDescriptor[] = [
			{ key: 'board-1', id: 'board-1', name: 'Board One' },
			{ key: 'board-2', id: 'board-2', name: 'Board Two' },
		];
		(
			trello as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: boards });
		(
			trello as unknown as {
				getProjectsForResourcesWithMetadataResult: (
					resources: ResourceDescriptor[],
				) => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = resources => {
			assert.deepEqual(resources, boards);
			return Promise.resolve({ value: { values: boards } });
		};

		const result = await manager.listProjects({ providerId: IssuesCloudHostIntegrationId.Trello });
		assert.deepEqual(result.items, [
			{ id: 'board-1', providerId: IssuesCloudHostIntegrationId.Trello, name: 'Board One', url: '' },
			{ id: 'board-2', providerId: IssuesCloudHostIntegrationId.Trello, name: 'Board Two', url: '' },
		]);

		manager.dispose();
	});

	test('listProjects surfaces git-host project metadata as warnings + fetchFailed (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'dev.azure.com',
		};

		(
			azure as unknown as {
				getProjectsForOrgResult: () => Promise<{
					value: { values: ProviderOrganization[]; metadata: { completeness: string; failures: unknown[] } };
				}>;
			}
		).getProjectsForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'p1',
							providerId: GitCloudHostIntegrationId.AzureDevOps,
							name: 'Proj',
							org: 'org',
							url: 'https://dev.azure.com/org/Proj',
						},
					],
					metadata: {
						completeness: 'partial',
						failures: [{ kind: 'authentication', scope: { projectId: 'broken' } }],
					},
				},
			});

		const result = await manager.listProjects({ providerId: GitCloudHostIntegrationId.AzureDevOps });
		assert.deepEqual(result.items, [
			{
				id: 'p1',
				providerId: GitCloudHostIntegrationId.AzureDevOps,
				name: 'Proj',
				org: 'org',
				url: 'https://dev.azure.com/org/Proj',
			},
		]);
		assert.equal(result.fetchFailed, true, 'metadata failures mark the read incomplete');
		assert.ok(
			result.warnings.some(w => w.kind === 'auth'),
			'the scope failure is surfaced as an auth warning',
		);

		manager.dispose();
	});

	test('listProjects marks a git-host project-discovery backstop non-authoritative (#5438)', async () => {
		const result = await listTruncatedProjects();

		assert.deepEqual(
			result.items.map(project => project.id),
			['p1'],
		);
		assert.equal(result.fetchFailed, true, 'a truncated flat hierarchy result is non-authoritative');
		const truncation = result.warnings.find(w => /truncat/i.test(w.message));
		assert.ok(truncation, 'the truncation remains diagnosable');
		assert.ok(truncation.message.startsWith('Project read'), `unexpected wording: ${truncation.message}`);
		// Nothing explained this truncation, so the read states it itself — carrying the omission that tells a
		// consumer the results are short but nothing failed and no fetch would return the rest.
		assert.deepEqual(truncation.omission, { kind: 'pagination-incomplete', recovery: 'none' });
	});

	test('listProjects scopes projects to the requested org resource', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [
			{ key: 'one', id: 'org-1', name: 'Org One' },
			{ key: 'two', id: 'org-2', name: 'Org Two' },
		];
		let capturedResources: ResourceDescriptor[] | undefined;
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: (
					resources: ResourceDescriptor[],
				) => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = (scopedResources: ResourceDescriptor[]) => {
			capturedResources = scopedResources;
			return Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		};

		const result = await manager.listProjects({ providerId: IssuesCloudHostIntegrationId.Jira, org: 'org-2' });
		assert.deepEqual(capturedResources, [resources[1]]);
		assert.deepEqual(result.items, [
			{
				id: 'p1',
				providerId: IssuesCloudHostIntegrationId.Jira,
				// The key, which is what a Jira project read takes; no `orgId`, since this descriptor names no parent.
				name: 'proj',
				org: 'Org Two',
				url: '',
			},
		]);

		manager.dispose();
	});

	test('listProjects attributes Jira projects to their parent resource by resourceId when multiple resources are present', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [
			{ key: 'alpha', id: 'site-1', name: 'Alpha Site' },
			{ key: 'beta', id: 'site-2', name: 'Beta Site' },
		];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: (
					resources: ResourceDescriptor[],
				) => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = scopedResources => {
			assert.deepEqual(scopedResources, resources);
			return Promise.resolve({
				value: {
					values: [{ key: 'proj-1', id: 'proj-1', name: 'Project One', resourceId: 'site-2' }],
				},
			});
		};

		const result = await manager.listProjects({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.deepEqual(result.items, [
			{
				id: 'proj-1',
				providerId: IssuesCloudHostIntegrationId.Jira,
				name: 'proj-1',
				org: 'Beta Site',
				orgId: 'site-2',
				url: '',
			},
		]);

		manager.dispose();
	});

	test('listOrgs and listProjects use the same resource label fallback when a resource has no name', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [{ key: 'site-key', id: 'site-id' }];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: { values: [{ key: 'proj-key', id: 'proj-id', name: 'Project', resourceId: 'site-id' }] },
			});

		const orgs = await manager.listOrgs({ providerId: IssuesCloudHostIntegrationId.Jira });
		const projects = await manager.listProjects({ providerId: IssuesCloudHostIntegrationId.Jira });

		assert.equal(orgs.items[0]?.name, 'site-id');
		assert.equal(projects.items[0]?.org, 'site-id');

		manager.dispose();
	});

	test('listOrgs/listProjects preserve provider attribution and project parent orgs across fan-out reads', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const github = await manager.get(GitCloudHostIntegrationId.GitHub);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);

		(github as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('gh');
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('az'),
			domain: 'dev.azure.com',
		};

		(
			github as unknown as {
				getOrganizationsForUserResult: () => Promise<{ value: { values: ProviderOrganization[] } }>;
			}
		).getOrganizationsForUserResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'gh-org',
							providerId: GitCloudHostIntegrationId.GitHub,
							name: 'octo',
							url: 'https://github.com/octo',
						},
					],
				},
			});
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () =>
			Promise.resolve({ value: [{ key: 'jira-site', id: 'site-1', name: 'Jira Site' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: (
					resources: ResourceDescriptor[],
				) => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = resources => {
			assert.deepEqual(resources, [{ key: 'jira-site', id: 'site-1', name: 'Jira Site' }]);
			return Promise.resolve({ value: { values: [{ key: 'proj', id: 'jira-proj', name: 'Platform' }] } });
		};
		(
			azure as unknown as {
				getProjectsForOrgResult: (org?: string) => Promise<{ value: PagedResult<ProviderOrganization> }>;
			}
		).getProjectsForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'az-proj',
							providerId: GitCloudHostIntegrationId.AzureDevOps,
							name: 'Services',
							org: 'acme',
							url: 'https://dev.azure.com/acme/Services',
						},
					],
				},
			});

		const orgs = await manager.listOrgs();
		assert.ok(
			orgs.items.some(item => item.providerId === GitCloudHostIntegrationId.GitHub && item.name === 'octo'),
			'aggregated org items retain their provider attribution',
		);
		assert.ok(
			orgs.items.some(item => item.providerId === IssuesCloudHostIntegrationId.Jira && item.name === 'Jira Site'),
			'issue-tracker org items retain their provider attribution',
		);

		const projects = await manager.listProjects();
		assert.ok(
			projects.items.some(
				item =>
					item.providerId === IssuesCloudHostIntegrationId.Jira &&
					item.name === 'proj' &&
					item.org === 'Jira Site',
			),
			'aggregated Jira project items retain the parent org',
		);
		assert.ok(
			projects.items.some(
				item =>
					item.providerId === GitCloudHostIntegrationId.AzureDevOps &&
					item.name === 'Services' &&
					item.org === 'acme',
			),
			'aggregated Azure project items retain the parent org',
		);

		manager.dispose();
	});

	test('an unresolved connectionId yields a no-connection warning, not a silent empty read (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		// The core returns undefined (no session) for a connection that can't be resolved. Without a supplied
		// connectionId that's a legit empty read; WITH one it means the account is gone/invalid.
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => Promise.resolve(undefined),
		});
		(gh as unknown as { resolveReadSession: () => Promise<undefined> }).resolveReadSession = () =>
			Promise.resolve(undefined);

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
			connectionId: 'ghost',
		});
		assert.equal(result.items.length, 0);
		assert.equal(result.warnings.length, 1, 'a broken connection surfaces a warning');
		assert.equal(result.warnings[0].kind, 'no-connection');
		assert.equal(result.warnings[0].connectionId, 'ghost');
		assert.equal(result.fetchFailed, true);

		manager.dispose();
	});

	test('a primary (no connectionId) empty read stays a silent empty result (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () => Promise.resolve(undefined),
		});
		(gh as unknown as { resolveReadSession: () => Promise<undefined> }).resolveReadSession = () =>
			Promise.resolve(undefined);

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			repos: repos,
		});
		assert.equal(result.items.length, 0);
		assert.equal(result.warnings.length, 0, 'no connectionId → not connected is not a warning');
		assert.equal(result.fetchFailed, undefined);

		manager.dispose();
	});

	test('listPullRequestsPage forwards page + pageSize to the read core for Repo-mode hosts (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let capturedPage: number | undefined;
		let capturedPageSize: number | undefined;
		stubApi(gl, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repo,
			getCurrentUser: () => Promise.resolve({ username: 'me' }),
			// PagingMode.Repo reads per repo via getPullRequestsForRepo (singular), where the page-number cursor
			// isn't understood — the requested page/pageSize must be forwarded explicitly.
			getPullRequestsForRepo: (_t: unknown, _r: unknown, opts: { page?: number; pageSize?: number }) => {
				capturedPage = opts.page;
				capturedPageSize = opts.pageSize;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			repos: [{ namespace: 'g', name: 'r' }],
			page: 3,
			itemsPerPage: 25,
		});
		assert.equal(capturedPage, 3, 'the requested page reaches the core (Repo-mode ignores a page cursor)');
		assert.equal(capturedPageSize, 25, 'the requested page size reaches the core');

		manager.dispose();
	});

	test('a malformed Repo-mode cursor degrades to the first page instead of throwing (#5481)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let called = false;
		stubApi(gl, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repo,
			getCurrentUser: () => Promise.resolve({ username: 'me' }),
			getPullRequestsForRepo: () => {
				called = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		// A cursor whose `cursors` is a truthy non-array would bypass the `?? []` fallback and reach `.map()`,
		// throwing. parseCursorInfo must reject the shape so the read falls back to the first page.
		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			repos: [{ namespace: 'g', name: 'r' }],
			cursor: JSON.stringify({ cursors: 'not-an-array' }),
		});
		assert.equal(called, true, 'the read still runs (first page) rather than throwing on the bad cursor');
		assert.equal(result.warnings.length, 0);

		manager.dispose();
	});

	test('listProjects discovers Azure DevOps projects via the git-host project hook (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'dev.azure.com',
		};

		(
			azure as unknown as {
				getProjectsForOrgResult: (org?: string) => Promise<{ value: PagedResult<ProviderOrganization> }>;
			}
		).getProjectsForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [
						{
							id: 'p1',
							providerId: GitCloudHostIntegrationId.AzureDevOps,
							name: 'Proj',
							org: 'org',
							url: 'https://dev.azure.com/org/Proj',
						},
					],
				},
			});

		const result = await manager.listProjects({ providerId: GitCloudHostIntegrationId.AzureDevOps });
		assert.deepEqual(result.items, [
			{
				id: 'p1',
				providerId: GitCloudHostIntegrationId.AzureDevOps,
				name: 'Proj',
				org: 'org',
				url: 'https://dev.azure.com/org/Proj',
			},
		]);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage aggregates issues across an org projects for issue providers (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [{ key: 'one', id: 'org-1', name: 'Org One' }];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		let capturedUser: string | undefined;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (
					p: unknown,
					o?: { user?: string },
				) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = (_p: unknown, o?: { user?: string }) => {
			capturedUser = o?.user;
			return Promise.resolve({ value: { values: [{ id: 'i1' } as unknown as IssueShape], truncated: false } });
		};

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.equal(result.items.length, 1, 'issues from the org projects are aggregated');
		assert.equal(capturedUser, 'me', 'defaults to the current-user scope');

		const broadened = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
		});
		assert.equal(broadened.items.length, 1);
		assert.equal(capturedUser, undefined, 'includeAllAssignees drops the user scope');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage collapses the identical warning several projects produced', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [{ key: 'one', id: 'org-1', name: 'Org One' }];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'a', id: 'p1', name: 'One', resourceId: 'org-1' },
						{ key: 'b', id: 'p2', name: 'Two', resourceId: 'org-1' },
						{ key: 'c', id: 'p3', name: 'Three', resourceId: 'org-1' },
					],
				},
			});
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		// One failing token fails every project the same way. The per-project warning is built from the provider
		// error alone and names no project, so all three are structurally identical.
		readProjectsOneByOne(jira);
		(
			jira as unknown as { getIssuesForProjectWithTruncationResult: () => Promise<{ error: Error }> }
		).getIssuesForProjectWithTruncationResult = () => Promise.resolve({ error: new Error('token expired') });

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.equal(result.warnings.length, 1, 'three projects failing identically report one warning, not three');
		assert.equal(result.fetchFailed, true);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage resolves the current user per resource, not just from the first one (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		const resources: ResourceDescriptor[] = [
			{ key: 'one', id: 'org-1', name: 'Org One' },
			{ key: 'two', id: 'org-2', name: 'Org Two' },
		];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1', name: 'Project One', resourceId: 'org-1' },
						{ key: 'p2', id: 'p2', name: 'Project Two', resourceId: 'org-2' },
					],
				},
			});
		(
			jira as unknown as {
				getAccountForResourceResult: (resource: ResourceDescriptor) => Promise<{ value: { username: string } }>;
			}
		).getAccountForResourceResult = (resource: ResourceDescriptor) => {
			const resourceId = (resource as { id?: string; key: string }).id ?? resource.key;
			return Promise.resolve({ value: { username: `${resourceId}-user` } });
		};

		const capturedReads: Array<{ projectId: string; user: string | undefined }> = [];
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (
					p: { id: string },
					o?: { user?: string },
				) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = (p: { id: string }, o?: { user?: string }) => {
			capturedReads.push({ projectId: p.id, user: o?.user });
			return Promise.resolve({
				value: { values: [{ id: `${p.id}-i` } as unknown as IssueShape], truncated: false },
			});
		};

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.equal(result.items.length, 2, 'issues from both resources are aggregated');
		assert.deepEqual(capturedReads, [
			{ projectId: 'p1', user: 'org-1-user' },
			{ projectId: 'p2', user: 'org-2-user' },
		]);

		manager.dispose();
	});

	test('projects without resource ids do not borrow a user from a partially resolved multi-resource scope', async () => {
		const manager = createIntegrationManager(createFakeRuntime());
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		const resources: ResourceDescriptor[] = [
			{ key: 'one', id: 'org-1', name: 'Org One' },
			{ key: 'two', id: 'org-2', name: 'Org Two' },
		];
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'p1', id: 'p1', name: 'Unattributed project' }] } });
		(
			jira as unknown as {
				getAccountForResourceResult: (
					resource: ResourceDescriptor,
				) => Promise<{ value?: { username: string }; error?: Error }>;
			}
		).getAccountForResourceResult = resource =>
			resource.id === 'org-1'
				? Promise.resolve({ value: { username: 'org-1-user' } })
				: Promise.resolve({ error: new Error('account lookup failed') });

		let issueReads = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			issueReads++;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		const result = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
		});

		assert.equal(issueReads, 0, 'the only resolved resource user is not applied to an unattributed project');
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.length > 0);
		manager.dispose();
	});

	test('listIssueTrackerIssuesPage does not re-emit a completed project after account recovery', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		const resources: ResourceDescriptor[] = ['1', '2', '3', '4'].map(id => ({
			key: `org-${id}`,
			id: `org-${id}`,
		}));
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: resources });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: ['1', '2', '3', '4'].map(id => ({
						key: `p${id}`,
						id: `p${id}`,
						resourceId: `org-${id}`,
					})),
				},
			});

		let orgOneLookups = 0;
		(
			jira as unknown as {
				getAccountForResourceResult: (
					resource: ResourceDescriptor,
				) => Promise<{ error: Error } | { value: { username: string } }>;
			}
		).getAccountForResourceResult = resource => {
			const resourceId = (resource as { id?: string; key: string }).id ?? resource.key;
			if (resourceId === 'org-1' && orgOneLookups++ === 0) {
				return Promise.resolve({ error: new Error('temporary account lookup failure') });
			}
			return Promise.resolve({ value: { username: `${resourceId}-user` } });
		};

		const reads: string[] = [];
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.id);
			return Promise.resolve({
				value: {
					values: [{ id: `${project.id}-issue` } as unknown as IssueShape],
					truncated: false,
				},
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
		});
		assert.deepEqual(reads, ['p2', 'p3']);
		assert.ok(first.cursor?.includes('retryProjects'));
		assert.ok(first.cursor?.includes('completedProjects'));

		reads.length = 0;
		const recovered = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.deepEqual(reads, ['p1', 'p4'], 'the shifted second window must not re-emit completed p3');
		assert.deepEqual(
			recovered.items.map(issue => issue.id),
			['p1-issue', 'p4-issue'],
		);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage pages by project window with a next-page cursor (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		// Three projects; with itemsPerPage 2 the first page covers 2 and reports a next-page cursor.
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1', name: 'P1' },
						{ key: 'p2', id: 'p2', name: 'P2' },
						{ key: 'p3', id: 'p3', name: 'P3' },
					],
				},
			});
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		const readProjects: string[] = [];
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (p: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = (p: { id: string }) => {
			readProjects.push(p.id);
			return Promise.resolve({
				value: { values: [{ id: `${p.id}-i` } as unknown as IssueShape], truncated: false },
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
		});
		assert.deepEqual(readProjects, ['p1', 'p2'], 'first page reads the first project window');
		assert.equal(first.hasMore, true, 'more project windows remain');
		assert.ok(first.cursor != null, 'a next-page cursor is threaded');

		readProjects.length = 0;
		const second = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.deepEqual(readProjects, ['p3'], 'the cursor advances to the remaining project');
		assert.equal(second.hasMore, false, 'no more windows after the last');
		assert.equal(second.cursor, undefined);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage retries a failed project alongside the next untouched window', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1' },
						{ key: 'p2', id: 'p2' },
						{ key: 'p3', id: 'p3' },
					],
				},
			});
		const reads: string[] = [];
		let p1Calls = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
				}) => Promise<{ error: Error } | { value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.id);
			if (project.id === 'p1' && p1Calls++ === 0) {
				return Promise.resolve({ error: new Error('temporary project failure') });
			}
			return Promise.resolve({
				value: { values: [{ id: `${project.id}-issue` } as unknown as IssueShape], truncated: false },
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
		});
		assert.deepEqual(reads, ['p1', 'p2']);
		assert.deepEqual(
			first.items.map(issue => issue.id),
			['p2-issue'],
		);
		assert.equal(first.hasMore, true, 'the untouched third project remains automatic progress');
		assert.ok(first.cursor?.includes('retryProjects'), 'the failed project is retained in the cursor');

		reads.length = 0;
		const second = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.deepEqual(reads, ['p1', 'p3'], 'the failed project is retried with the untouched window');
		assert.deepEqual(
			second.items.map(issue => issue.id),
			['p1-issue', 'p3-issue'],
		);
		assert.equal(second.hasMore, false);
		assert.equal(second.cursor, undefined, 'successful retries are removed from the cursor');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage retries only failed projects in unpaged aggregate mode', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1' },
						{ key: 'p2', id: 'p2' },
					],
				},
			});
		const reads: string[] = [];
		let p2Calls = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
				}) => Promise<{ error: Error } | { value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.id);
			if (project.id === 'p2' && p2Calls++ === 0) {
				return Promise.resolve({ error: new Error('temporary project failure') });
			}
			return Promise.resolve({
				value: {
					values: [{ id: `${project.id}-issue` } as unknown as IssueShape],
					truncated: false,
				},
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
		});
		assert.deepEqual(reads, ['p1', 'p2']);
		assert.deepEqual(
			first.items.map(issue => issue.id),
			['p1-issue'],
		);
		assert.equal(first.hasMore, false);
		assert.ok(first.cursor?.includes('"unpaged":true'));
		assert.ok(first.cursor?.includes('retryProjects'));

		reads.length = 0;
		const retried = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			cursor: first.cursor,
		});
		assert.deepEqual(reads, ['p2'], 'the healthy project is not re-read by an unpaged retry-only cursor');
		assert.deepEqual(
			retried.items.map(issue => issue.id),
			['p2-issue'],
		);
		assert.equal(retried.cursor, undefined);

		manager.dispose();
	});

	for (const { mode, pagination } of [
		{ mode: 'unpaged', pagination: {} },
		{ mode: 'paginated', pagination: { itemsPerPage: 2 } },
	] as const) {
		test(`listIssueTrackerIssuesPage preserves a terminal ${mode} retry across partial discovery`, async () => {
			const runtime = createFakeRuntime();
			const manager = createIntegrationManager(runtime);
			const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

			(
				jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
			).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });

			let discoveryCalls = 0;
			(
				jira as unknown as {
					getProjectsForResourcesWithMetadataResult: () => Promise<{
						value: {
							values: ResourceDescriptor[];
							metadata: CollectionMetadata;
						};
					}>;
				}
			).getProjectsForResourcesWithMetadataResult = () => {
				discoveryCalls++;
				return Promise.resolve({
					value: {
						values:
							discoveryCalls === 2
								? [{ key: 'p2', id: 'p2' }]
								: [
										{ key: 'p1', id: 'p1' },
										{ key: 'p2', id: 'p2' },
									],
						metadata:
							discoveryCalls === 2
								? {
										completeness: 'partial',
										failures: [{ kind: 'authentication', scope: { resourceId: 'missing' } }],
									}
								: { completeness: 'complete', failures: [] },
					},
				});
			};

			const reads: string[] = [];
			let p2Calls = 0;
			readProjectsOneByOne(jira);
			(
				jira as unknown as {
					getIssuesForProjectWithTruncationResult: (project: {
						id: string;
					}) => Promise<{ error: Error } | { value: { values: IssueShape[]; truncated: boolean } }>;
				}
			).getIssuesForProjectWithTruncationResult = project => {
				reads.push(project.id);
				if (project.id === 'p2' && p2Calls++ === 0) {
					return Promise.resolve({ error: new Error('temporary project failure') });
				}
				return Promise.resolve({
					value: {
						values: [{ id: `${project.id}-issue` } as unknown as IssueShape],
						truncated: false,
					},
				});
			};

			const first = await manager.listIssueTrackerIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				includeAllAssignees: true,
				...pagination,
			});
			assert.deepEqual(reads, ['p1', 'p2']);
			assert.deepEqual(
				first.items.map(issue => issue.id),
				['p1-issue'],
			);
			assert.equal(first.hasMore, false, 'a terminal retry remains manual');
			const firstCursor = JSON.parse(first.cursor!) as {
				retryPages?: number[];
				retryProjects?: string[];
				completedProjects?: string[];
			};
			assert.deepEqual(firstCursor.retryPages, [1], 'the origin window survives a terminal retry');
			assert.deepEqual(firstCursor.retryProjects, [JSON.stringify(['', 'p2'])]);
			assert.deepEqual(firstCursor.completedProjects, [JSON.stringify(['', 'p1'])]);

			reads.length = 0;
			const partialRetry = await manager.listIssueTrackerIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				includeAllAssignees: true,
				...pagination,
				cursor: first.cursor,
			});
			assert.deepEqual(reads, ['p2']);
			assert.deepEqual(
				partialRetry.items.map(issue => issue.id),
				['p2-issue'],
			);
			assert.equal(partialRetry.fetchFailed, true);
			assert.equal(partialRetry.hasMore, false);
			const partialCursor = JSON.parse(partialRetry.cursor!) as {
				retryPages?: number[];
				completedProjects?: string[];
			};
			assert.deepEqual(partialCursor.retryPages, [1]);
			assert.deepEqual(partialCursor.completedProjects?.sort(), [
				JSON.stringify(['', 'p1']),
				JSON.stringify(['', 'p2']),
			]);

			reads.length = 0;
			const recovered = await manager.listIssueTrackerIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				includeAllAssignees: true,
				...pagination,
				cursor: partialRetry.cursor,
			});
			assert.deepEqual(reads, [], 'completed projects are not re-emitted after discovery recovers');
			assert.deepEqual(recovered.items, []);
			assert.equal(recovered.cursor, undefined);

			manager.dispose();
		});
	}

	test('listIssueTrackerIssuesPage resumes a retry by project id after the project keys were renamed', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });

		let keys = { p1: 'ALPHA', p2: 'BETA' };
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: keys.p1, id: 'p1', resourceId: 'org-1' },
						{ key: keys.p2, id: 'p2', resourceId: 'org-1' },
					] as ResourceDescriptor[],
				},
			});

		const reads: string[] = [];
		let p2Calls = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
					key: string;
				}) => Promise<{ error: Error } | { value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.key);
			if (project.id === 'p2' && p2Calls++ === 0) {
				return Promise.resolve({ error: new Error('temporary project failure') });
			}
			return Promise.resolve({
				value: { values: [{ id: `${project.id}-issue` } as unknown as IssueShape], truncated: false },
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
		});
		assert.deepEqual(reads, ['ALPHA', 'BETA']);
		assert.deepEqual(
			first.items.map(issue => issue.id),
			['p1-issue'],
		);
		assert.ok(first.cursor != null);

		keys = { p1: 'ALPHA2', p2: 'BETA2' };
		reads.length = 0;
		const resumed = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.deepEqual(reads, ['BETA2'], 'the completed project is not re-read and the retrying one is not dropped');
		assert.deepEqual(
			resumed.items.map(issue => issue.id),
			['p2-issue'],
		);
		assert.equal(resumed.fetchFailed, undefined);
		assert.equal(resumed.hasMore, false);
		assert.equal(resumed.cursor, undefined);

		// A cursor minted when the bookkeeping also carried the project key resumes the same way.
		const cursor = JSON.parse(first.cursor) as { retryProjects?: string[]; completedProjects?: string[] };
		assert.deepEqual(cursor.retryProjects, [JSON.stringify(['org-1', 'p2'])]);
		assert.deepEqual(cursor.completedProjects, [JSON.stringify(['org-1', 'p1'])]);
		const legacyCursor = JSON.stringify({
			...cursor,
			retryProjects: [JSON.stringify(['org-1', 'p2', 'BETA'])],
			completedProjects: [JSON.stringify(['org-1', 'p1', 'ALPHA'])],
		});
		reads.length = 0;
		const legacy = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: legacyCursor,
		});
		assert.deepEqual(reads, ['BETA2']);
		assert.deepEqual(
			legacy.items.map(issue => issue.id),
			['p2-issue'],
		);
		assert.equal(legacy.fetchFailed, undefined);
		assert.equal(legacy.hasMore, false);
		assert.equal(legacy.cursor, undefined);

		manager.dispose();
	});

	test('issue-tracker cursor bookkeeping keys a project with no id by its key, from a legacy cursor too', () => {
		assert.equal(projectKey({ key: 'KEY', resourceId: 'org-1' }), JSON.stringify(['org-1', 'KEY']));
		assert.equal(projectKey({ key: 'KEY', id: 'p1', resourceId: 'org-1' }), JSON.stringify(['org-1', 'p1']));

		const parsed = parseIssueTrackerPageCursor(
			JSON.stringify({
				type: 'issue-tracker-page',
				currentPage: 2,
				retryProjects: [JSON.stringify(['org-1', '', 'KEY']), JSON.stringify(['org-1', 'KEY'])],
				completedProjects: [JSON.stringify(['org-1', 'p1', 'ALPHA'])],
			}),
		);
		assert.deepEqual(parsed?.retryProjects, [JSON.stringify(['org-1', 'KEY'])]);
		assert.deepEqual(parsed?.completedProjects, [JSON.stringify(['org-1', 'p1'])]);
	});

	test('listIssueTrackerIssuesPage keeps total discovery failure retry-only', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		let calls = 0;
		(jira as unknown as { getResourcesForUserResult: () => Promise<{ error: Error }> }).getResourcesForUserResult =
			() => {
				calls += 1;
				return Promise.resolve({ error: new Error('discovery unavailable') });
			};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
		});
		assert.equal(first.fetchFailed, true);
		assert.equal(first.hasMore, false, 'a persistent discovery failure cannot drive an automatic loop');
		assert.ok(first.cursor?.includes('retryPages'), 'manual retry state is preserved');
		assert.equal(calls, 1);

		const second = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.equal(second.hasMore, false);
		assert.equal(calls, 2, 'the discovery read repeats only when the caller explicitly reuses the cursor');

		manager.dispose();
	});

	for (const providerId of [
		IssuesCloudHostIntegrationId.Jira,
		IssuesCloudHostIntegrationId.Linear,
		IssuesCloudHostIntegrationId.Trello,
	]) {
		test(`a ${providerId} resource discovery with no data is incomplete, not an empty account`, async () => {
			const runtime = createFakeRuntime();
			const manager = createIntegrationManager(runtime);
			const tracker = await manager.get(providerId);
			(tracker as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
			let calls = 0;
			(
				tracker as unknown as { getProviderResourcesForUser: () => Promise<undefined> }
			).getProviderResourcesForUser = () => {
				calls += 1;
				return Promise.resolve(undefined);
			};

			const selected = await manager.listIssueTrackerIssuesPage({
				providerId: providerId,
				org: 'site',
				project: 'OPS',
				itemsPerPage: 2,
			});
			assert.equal(selected.page.truncated, true);
			assert.equal(
				selected.warnings.some(w => w.selector != null),
				false,
				'an unconfirmed discovery does not report the selection removed',
			);

			const page = await manager.listIssueTrackerIssuesPage({ providerId: providerId, itemsPerPage: 2 });
			assert.deepEqual(page.items, []);
			assert.equal(page.page.truncated, true);
			assert.equal(page.fetchFailed, undefined, 'the read answered; it only could not confirm completeness');
			assert.equal(page.hasMore, false, 'retry-only state cannot drive an automatic loop');
			assert.ok(page.cursor?.includes('retryPages'), 'the page carries a retry cursor');
			assert.equal(page.warnings.length, 1);
			assert.equal(page.warnings[0].kind, 'other');
			assert.match(page.warnings[0].message, /completeness could not be confirmed/i);

			const callsBeforeRetry = calls;
			const retried = await manager.listIssueTrackerIssuesPage({
				providerId: providerId,
				itemsPerPage: 2,
				cursor: page.cursor,
			});
			assert.equal(retried.page.truncated, true);
			assert.ok(calls > callsBeforeRetry, 'reusing the cursor repeats the discovery');

			const orgs = await manager.listOrgs({ providerId: providerId });
			assert.deepEqual(orgs.items, []);
			assert.equal(orgs.fetchFailed, true);
			assert.match(orgs.warnings[0]?.message ?? '', /completeness could not be confirmed/i);

			const projects = await manager.listProjects({ providerId: providerId });
			assert.deepEqual(projects.items, []);
			assert.equal(projects.fetchFailed, true);
			assert.match(projects.warnings[0]?.message ?? '', /completeness could not be confirmed/i);

			manager.dispose();
		});

		test(`a ${providerId} resource discovery answering [] still means no resources`, async () => {
			const runtime = createFakeRuntime();
			const manager = createIntegrationManager(runtime);
			const tracker = await manager.get(providerId);
			(tracker as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');
			(
				tracker as unknown as { getProviderResourcesForUser: () => Promise<ResourceDescriptor[]> }
			).getProviderResourcesForUser = () => Promise.resolve([]);

			const page = await manager.listIssueTrackerIssuesPage({ providerId: providerId, itemsPerPage: 2 });
			assert.deepEqual(page.items, []);
			assert.deepEqual(page.warnings, []);
			assert.equal(page.page.truncated, undefined);
			assert.equal(page.fetchFailed, undefined);
			assert.equal(page.cursor, undefined);

			const orgs = await manager.listOrgs({ providerId: providerId });
			assert.deepEqual(orgs.warnings, []);
			assert.equal(orgs.fetchFailed, undefined);

			const projects = await manager.listProjects({ providerId: providerId });
			assert.deepEqual(projects.warnings, []);
			assert.equal(projects.fetchFailed, undefined);

			manager.dispose();
		});

		test(`an unconnected ${providerId} still reads as empty`, async () => {
			const runtime = createFakeRuntime();
			const manager = createIntegrationManager(runtime);
			const tracker = await manager.get(providerId);
			let calls = 0;
			(
				tracker as unknown as { getProviderResourcesForUser: () => Promise<undefined> }
			).getProviderResourcesForUser = () => {
				calls += 1;
				return Promise.resolve(undefined);
			};

			const page = await manager.listIssueTrackerIssuesPage({ providerId: providerId, itemsPerPage: 2 });
			assert.deepEqual(page.warnings, []);
			assert.equal(page.page.truncated, undefined);
			assert.equal(page.fetchFailed, undefined);
			assert.equal(page.cursor, undefined);

			const orgs = await manager.listOrgs({ providerId: providerId });
			assert.deepEqual(orgs.warnings, []);
			assert.equal(orgs.fetchFailed, undefined);

			const projects = await manager.listProjects({ providerId: providerId });
			assert.deepEqual(projects.warnings, []);
			assert.equal(projects.fetchFailed, undefined);
			assert.equal(calls, 0, 'no session resolves, so the provider is never asked');

			manager.dispose();
		});
	}

	test('listIssueTrackerIssuesPage rejects git-host providers explicitly', async () => {
		const manager = createIntegrationManager(createFakeRuntime());

		const result = await manager.listIssueTrackerIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
		});

		assert.deepEqual(result.items, []);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.hasMore, false);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].providerId, GitCloudHostIntegrationId.GitHub);
		assert.match(result.warnings[0].message, /use an issue-tracker integration/i);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage resumes untouched windows after discovery recovers', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		let discoveryCalls = 0;
		(
			jira as unknown as {
				getResourcesForUserResult: () => Promise<{ error: Error } | { value: ResourceDescriptor[] }>;
			}
		).getResourcesForUserResult = () => {
			discoveryCalls += 1;
			return discoveryCalls === 1
				? Promise.resolve({ error: new Error('temporary discovery failure') })
				: Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });
		};
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{
					value: { values: ResourceDescriptor[] };
				}>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1' },
						{ key: 'p2', id: 'p2' },
						{ key: 'p3', id: 'p3' },
					],
				},
			});
		const reads: string[] = [];
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.id);
			return Promise.resolve({
				value: {
					values: [{ id: `${project.id}-issue` } as unknown as IssueShape],
					truncated: false,
				},
			});
		};

		const failed = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
		});
		assert.equal(failed.hasMore, false);
		assert.ok(failed.cursor != null);

		const recovered = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: failed.cursor,
		});
		assert.deepEqual(reads, ['p1', 'p2']);
		assert.equal(recovered.hasMore, true, 'the next untouched window remains reachable');
		assert.ok(recovered.cursor != null);

		reads.length = 0;
		const final = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: recovered.cursor,
		});
		assert.deepEqual(reads, ['p3']);
		assert.equal(final.hasMore, false);
		assert.equal(final.cursor, undefined);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage does not re-emit completed projects while retrying discovery', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });
		let discoveryCalls = 0;
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{
					value: {
						values: ResourceDescriptor[];
						metadata: CollectionMetadata;
					};
				}>;
			}
		).getProjectsForResourcesWithMetadataResult = () => {
			discoveryCalls += 1;
			return Promise.resolve({
				value: {
					values:
						discoveryCalls === 1
							? [
									{ key: 'p1', id: 'p1' },
									{ key: 'p2', id: 'p2' },
								]
							: [
									{ key: 'p1', id: 'p1' },
									{ key: 'p2', id: 'p2' },
									{ key: 'p3', id: 'p3' },
								],
					metadata:
						discoveryCalls === 1
							? {
									completeness: 'partial',
									failures: [{ kind: 'authentication', scope: { resourceId: 'missing' } }],
								}
							: { completeness: 'complete', failures: [] },
				},
			});
		};
		const reads: string[] = [];
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (project: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = project => {
			reads.push(project.id);
			return Promise.resolve({
				value: {
					values: [{ id: `${project.id}-issue` } as unknown as IssueShape],
					truncated: false,
				},
			});
		};

		const first = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
		});
		assert.deepEqual(
			first.items.map(issue => issue.id),
			['p1-issue', 'p2-issue'],
		);
		assert.ok(first.cursor?.includes('completedProjects'));

		reads.length = 0;
		const recovered = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: first.cursor,
		});
		assert.deepEqual(reads, [], 'successful projects from the retried window are not read twice');
		assert.deepEqual(recovered.items, []);
		assert.equal(recovered.hasMore, true, 'the newly discovered next window remains reachable');

		const final = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			itemsPerPage: 2,
			cursor: recovered.cursor,
		});
		assert.deepEqual(
			final.items.map(issue => issue.id),
			['p3-issue'],
		);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage preserves unpaged aggregation across a discovery retry', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);
		let discoveryCalls = 0;
		(
			jira as unknown as {
				getResourcesForUserResult: () => Promise<{ error: Error } | { value: ResourceDescriptor[] }>;
			}
		).getResourcesForUserResult = () => {
			discoveryCalls += 1;
			return discoveryCalls === 1
				? Promise.resolve({ error: new Error('temporary discovery failure') })
				: Promise.resolve({ value: [{ key: 'one', id: 'org-1' }] });
		};
		const projects = Array.from({ length: 25 }, (_, index) => ({
			key: `p${index}`,
			id: `p${index}`,
		}));
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{
					value: { values: ResourceDescriptor[] };
				}>;
			}
		).getProjectsForResourcesWithMetadataResult = () => Promise.resolve({ value: { values: projects } });
		let issueReads = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			issueReads += 1;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		const failed = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
		});
		assert.ok(failed.cursor != null);

		const recovered = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			cursor: failed.cursor,
		});
		assert.equal(issueReads, 25, 'the retry keeps the original aggregate-all mode');
		assert.equal(recovered.hasMore, false);
		assert.equal(recovered.cursor, undefined);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage: no paging options reads every project (no silent default-window cap) (#5438)', async () => {
		// A caller that passes none of page/cursor/itemsPerPage keeps the "aggregate everything" contract:
		// all matched projects are read in one page even past the default window of 20, with hasMore false.
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		const projects = Array.from({ length: 25 }, (_, i) => ({ key: `p${i}`, id: `p${i}`, name: `P${i}` }));
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () => Promise.resolve({ value: { values: projects } });
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		let reads = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (p: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = (p: { id: string }) => {
			reads += 1;
			return Promise.resolve({
				value: { values: [{ id: `${p.id}-i` } as unknown as IssueShape], truncated: false },
			});
		};

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.equal(reads, 25, 'every matched project is read, not just the first default window');
		assert.equal(result.items.length, 25, 'issues from all projects are aggregated');
		assert.equal(result.hasMore, false, 'a non-paged read reports no further windows');
		assert.equal(result.cursor, undefined);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage: an unsupported issue filter warns + fetchFailed instead of degrading (#5438)', async () => {
		// Linear/Trello support only the Assignee filter. A caller asking for Author must not silently get an
		// Assignee-scoped (or unfiltered) set — it must be surfaced as a warning + fetchFailed.
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);

		(
			linear as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			linear as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 't1', id: 't1', name: 'Team 1' }] } });
		let read = false;
		readProjectsOneByOne(linear);
		(
			linear as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			read = true;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		const result = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Linear,
			filters: [IssueFilter.Author],
		});
		assert.equal(result.items.length, 0);
		assert.equal(result.fetchFailed, true, 'an unsupported filter is a failed read, not an empty result');
		assert.ok(result.warnings.length >= 1, 'a warning explains the unsupported filter');
		assert.equal(read, false, 'no project is read when the filter is unsupported');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage: an exact-boundary window (projects === itemsPerPage) is not marked hasMore (#5438)', async () => {
		// Guards the `>` vs `>=` boundary in `moreProjectWindows`: exactly itemsPerPage projects is a single
		// full page with nothing left over, so hasMore must be false and no cursor threaded.
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({
				value: {
					values: [
						{ key: 'p1', id: 'p1', name: 'P1' },
						{ key: 'p2', id: 'p2', name: 'P2' },
					],
				},
			});
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: (p: {
					id: string;
				}) => Promise<{ value: { values: IssueShape[]; truncated: boolean } }>;
			}
		).getIssuesForProjectWithTruncationResult = (p: { id: string }) =>
			Promise.resolve({ value: { values: [{ id: `${p.id}-i` } as unknown as IssueShape], truncated: false } });

		const result = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			itemsPerPage: 2,
		});
		assert.equal(result.items.length, 2, 'both projects fit in the single boundary page');
		assert.equal(result.hasMore, false, 'exactly itemsPerPage projects leaves nothing for a next window');
		assert.equal(result.cursor, undefined, 'no cursor when there is no next window');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage: a project filter matching nothing returns an empty page, not an error (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'p1', id: 'p1', name: 'P1' }] } });
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		// The lists as the provider holds them now, which confirm the filter matches nothing.
		Object.assign(jira, {
			getUncachedDiscoveryResult: () =>
				Promise.resolve({
					value: {
						resources: [{ key: 'one', id: 'org-1', name: 'Org One' }],
						projects: { values: [{ key: 'p1', id: 'p1', name: 'P1' }] },
					},
				}),
			getUncachedAccountForResourceResult: () => Promise.resolve({ value: { username: 'me' } }),
		});
		let issueReads = 0;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			issueReads += 1;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		const result = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			project: 'does-not-exist',
		});
		assert.equal(result.items.length, 0, 'no issues when the project filter matches nothing');
		assert.equal(result.hasMore, false);
		assert.equal(result.fetchFailed, undefined, 'a zero-match filter is an empty page, not a failure');
		assert.equal(issueReads, 0, 'no project is read when none match the filter');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage surfaces a failed issue read as a warning + fetchFailed, not empty (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);

		(
			linear as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			linear as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		(
			linear as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		// A thrown/unsupported read (Linear's not-implemented) recovers into { error } at the result core.
		readProjectsOneByOne(linear);
		(
			linear as unknown as { getIssuesForProjectWithTruncationResult: () => Promise<{ error: Error }> }
		).getIssuesForProjectWithTruncationResult = () =>
			Promise.resolve({ error: new Error('Method not implemented.') });

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Linear });
		assert.equal(result.items.length, 0);
		assert.equal(result.fetchFailed, true, 'a failed read is not silently reported as empty');
		assert.ok(result.warnings.length >= 1, 'the failure surfaces a warning');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage warns instead of broadening when the current user cannot be resolved (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		// Current-user lookup fails → undefined. Must NOT broaden to all-visible.
		(
			jira as unknown as { getAccountForResourceResult: () => Promise<{ value: undefined }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: undefined });
		let readCalled = false;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			readCalled = true;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
		assert.equal(readCalled, false, 'the issue read is skipped rather than run unscoped (all-visible)');
		assert.equal(result.fetchFailed, true);
		assert.ok(result.warnings.length >= 1, 'the unresolved-user failure surfaces a warning');

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage warns on includeAllAssignees combined with an author filter (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const jira = await manager.get(IssuesCloudHostIntegrationId.Jira);

		(
			jira as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			jira as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		let readCalled = false;
		readProjectsOneByOne(jira);
		(
			jira as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: boolean };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () => {
			readCalled = true;
			return Promise.resolve({ value: { values: [], truncated: false } });
		};

		// includeAllAssignees drops the user scope, but an author filter needs one; the combination would make
		// Jira fall through to an unscoped fetch returning EVERY issue. The facade must reject it, not read.
		const result = await manager.listIssueTrackerIssuesPage({
			providerId: IssuesCloudHostIntegrationId.Jira,
			includeAllAssignees: true,
			filters: [IssueFilter.Author],
		});
		assert.equal(readCalled, false, 'the read is skipped rather than run unscoped');
		assert.equal(result.fetchFailed, true);
		assert.ok(
			result.warnings.some(w => /includeAllAssignees/i.test(w.message)),
			'the incompatible combination is surfaced as a warning',
		);

		manager.dispose();
	});

	test('listIssueTrackerIssuesPage surfaces a provider-native truncation as a warning + page.truncated, not fetchFailed (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const linear = await manager.get(IssuesCloudHostIntegrationId.Linear);

		(
			linear as unknown as { getResourcesForUserResult: () => Promise<{ value: ResourceDescriptor[] }> }
		).getResourcesForUserResult = () => Promise.resolve({ value: [{ key: 'one', id: 'org-1', name: 'Org One' }] });
		(
			linear as unknown as {
				getProjectsForResourcesWithMetadataResult: () => Promise<{ value: { values: ResourceDescriptor[] } }>;
			}
		).getProjectsForResourcesWithMetadataResult = () =>
			Promise.resolve({ value: { values: [{ key: 'proj', id: 'p1', name: 'Project One' }] } });
		(
			linear as unknown as { getAccountForResourceResult: () => Promise<{ value: { username: string } }> }
		).getAccountForResourceResult = () => Promise.resolve({ value: { username: 'me' } });
		// A provider-native cap (e.g. Trello's cards_limit) returns data but flags truncation with no cursor.
		readProjectsOneByOne(linear);
		(
			linear as unknown as {
				getIssuesForProjectWithTruncationResult: () => Promise<{
					value: { values: IssueShape[]; truncated: true; recovery: 'none' };
				}>;
			}
		).getIssuesForProjectWithTruncationResult = () =>
			Promise.resolve({
				value: { values: [{ id: 'i1' } as unknown as IssueShape], truncated: true, recovery: 'none' },
			});

		const result = await manager.listIssueTrackerIssuesPage({ providerId: IssuesCloudHostIntegrationId.Linear });

		assert.equal(result.items.length, 1, 'the cards the provider did return are preserved');
		assert.equal(result.page.truncated, true, 'a provider-native cap sets terminal truncation');
		assert.equal(result.hasMore, false, 'no next window — a cap is terminal, not paginated');
		assert.equal(result.cursor, undefined, 'no cursor is invented for a provider-native cap');
		assert.equal(result.fetchFailed, undefined, 'a successful-but-capped read is not a fetch failure');
		assert.equal(result.warnings.length, 1, 'a single provider-neutral incompleteness warning');
		assert.equal(result.warnings[0].kind, 'other');
		assert.ok(
			!/100 per category/i.test(result.warnings[0].message),
			'the warning is provider-neutral, not the GitHub account-wide text',
		);

		manager.dispose();
	});

	test('listPullRequestsPage warns instead of fetching all when no requested filter is supported (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		// Bitbucket's supportedPullRequestFilters is [Author, ReviewRequested] — `Assignee` is genuinely
		// unsupported, so resolvePullRequestFilters returns unsupported and the preflight guard fires. (GitLab
		// would be wrong here: it DOES support Assignee, so the guard wouldn't trigger for the right reason.)
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		let readCalled = false;
		stubApi(bb, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repo,
			getPullRequestsForRepo: () => {
				readCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
			getPullRequestsForRepos: () => {
				readCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.Bitbucket,
			repos: [{ namespace: 'g', name: 'r' }],
			filters: [PullRequestFilter.Assignee],
		});
		assert.equal(readCalled, false, 'the read is skipped rather than run unfiltered');
		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].kind, 'unsupported');

		manager.dispose();
	});

	test('listPullRequestsPage warns instead of dropping a partially unsupported filter set (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		let readCalled = false;
		stubApi(gl, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repo,
			getPullRequestsForRepo: () => {
				readCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
			getPullRequestsForRepos: () => {
				readCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		const result = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitLab,
			repos: [{ namespace: 'g', name: 'r' }],
			filters: [PullRequestFilter.Author, PullRequestFilter.Mention],
		});
		assert.equal(readCalled, false, 'the read is skipped rather than dropping the unsupported filter');
		assert.equal(result.fetchFailed, true);
		assert.equal(result.warnings.length, 1);
		assert.equal(result.warnings[0].kind, 'unsupported');

		manager.dispose();
	});

	test('listRepos with no org walks the user-affiliated GitHub repos (#5571)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let capturedAffiliations: string[] | undefined;
		let orgReadCalled = false;
		stubApi(gh, {
			getReposForCurrentUser: (_t: unknown, opts: { affiliations?: string[] }) => {
				capturedAffiliations = opts.affiliations;
				return Promise.resolve({
					values: [
						{ id: 'r1', namespace: 'me', name: 'personal' } as unknown as ProviderRepository,
						{ id: 'r2', namespace: 'octo', name: 'collab' } as unknown as ProviderRepository,
					],
					paging: { more: false, cursor: '{}' },
				});
			},
			getReposForOrg: () => {
				orgReadCalled = true;
				return Promise.resolve({ values: [], paging: { more: false, cursor: '{}' } });
			},
		});

		const result = await manager.listRepos({ providerId: GitCloudHostIntegrationId.GitHub });

		assert.deepEqual(
			capturedAffiliations,
			['owner', 'collaborator', 'organization_member'],
			'the account-wide walk requests the full gkcli-parity affiliation set',
		);
		assert.equal(orgReadCalled, false, 'the org-scoped read is not used for the account-wide walk');
		assert.deepEqual(
			result.items.map(r => `${r.namespace}/${r.name}`),
			['me/personal', 'octo/collab'],
			'user-affiliated repos across owners are returned',
		);
		assert.equal(result.fetchFailed, undefined);

		manager.dispose();
	});

	test('listRepos with no org reports unsupported for hosts without a user-affiliated read (#5571)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		// Bitbucket repos can only be walked per workspace; an org-less read must say so (so the caller fans
		// out per org) instead of returning a silent empty page or misusing the org-scoped hook.
		let orgReadCalled = false;
		(
			bb as unknown as {
				getRepositoriesForOrgResult: () => Promise<IntegrationResult<PagedResult<ProviderRepository>>>;
			}
		).getRepositoriesForOrgResult = () => {
			orgReadCalled = true;
			return Promise.resolve({ value: { values: [], paging: { more: false, cursor: '{}' } } });
		};

		const result = await manager.listRepos({ providerId: GitCloudHostIntegrationId.Bitbucket });

		assert.equal(orgReadCalled, false, 'the org-scoped read is not silently substituted');
		assert.equal(result.fetchFailed, true);
		assert.equal(result.items.length, 0);
		assert.ok(
			result.warnings.some(w => /account-wide repository discovery is not supported/i.test(w.message)),
			'the unsupported account-wide walk is reported explicitly',
		);

		manager.dispose();
	});

	test('listRepos with no org threads the continuation cursor through the user-affiliated walk (#5571)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		const seenCursors: (string | undefined)[] = [];
		stubApi(gh, {
			getReposForCurrentUser: (_t: unknown, opts: { cursor?: string }) => {
				seenCursors.push(opts.cursor);
				return Promise.resolve({
					values: [{ id: 'r1', namespace: 'me', name: 'repo' } as unknown as ProviderRepository],
					paging: {
						more: seenCursors.length === 1,
						cursor: seenCursors.length === 1 ? JSON.stringify({ value: 2, type: 'page' }) : '{}',
					},
				});
			},
		});

		const first = await manager.listRepos({ providerId: GitCloudHostIntegrationId.GitHub });
		assert.equal(first.hasMore, true);
		assert.ok(first.cursor != null, 'a resumable cursor is returned');

		const second = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.GitHub,
			cursor: first.cursor,
		});
		assert.equal(second.hasMore, false);
		assert.equal(
			seenCursors[1],
			JSON.stringify({ value: 2, type: 'page' }),
			'the continuation cursor reaches the provider read',
		);

		manager.dispose();
	});

	test('listRepos advances a cursor-only user walk when the caller supplies only page N', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gl = await manager.get(GitCloudHostIntegrationId.GitLab);
		(gl as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'gitlab.com',
		};

		const nextCursor = JSON.stringify({ value: 'next', type: 'cursor' });
		const seenCursors: (string | undefined)[] = [];
		stubApi(gl, {
			getReposForCurrentUser: (_t: unknown, options: { cursor?: string }) => {
				seenCursors.push(options.cursor);
				const secondPage = options.cursor === nextCursor;
				return Promise.resolve({
					values: [
						{
							id: secondPage ? 'r2' : 'r1',
							namespace: 'acme',
							name: secondPage ? 'page-2' : 'page-1',
						} as unknown as ProviderRepository,
					],
					paging: secondPage ? { more: false, cursor: '{}' } : { more: true, cursor: nextCursor },
				});
			},
		});

		const result = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.GitLab,
			page: 2,
		});

		assert.deepEqual(seenCursors, [JSON.stringify({ value: 2, type: 'page' }), nextCursor]);
		assert.deepEqual(
			result.items.map(repo => repo.name),
			['page-2'],
			'only the requested page is returned',
		);
		assert.equal(result.page.currentPage, 2);
		assert.equal(result.hasMore, false);

		manager.dispose();
	});

	test('listRepos reports the requested page and a resumable next-page cursor for numbered-page hosts (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		// Bitbucket applies the requested page but echoes no `currentPage`; it reports its successor as
		// `nextPage`, which the paging layer surfaces as a `type:'page'` cursor (see `getPagedResult`). The facade
		// must still report the requested page (not a stuck 1) and hand back that resumable cursor — otherwise a
		// currentPage+1 consumer loops on page 2 forever.
		(
			bb as unknown as {
				getRepositoriesForOrgResult: (
					org: string,
					options?: { cursor?: string },
				) => Promise<IntegrationResult<PagedResult<ProviderRepository>>>;
			}
		).getRepositoriesForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [{ name: 'r', namespace: 'org' } as unknown as ProviderRepository],
					paging: { more: true, cursor: JSON.stringify({ value: 3, type: 'page' }), nextPage: 3 },
				},
			});

		const result = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.Bitbucket,
			org: 'org',
			page: 2,
		});
		assert.equal(result.page.currentPage, 2, 'the requested page is reported, not a stuck 1');
		assert.equal(result.hasMore, true);
		assert.equal(
			result.cursor,
			JSON.stringify({ value: 3, type: 'page' }),
			'the provider next-page cursor is threaded back',
		);

		manager.dispose();
	});

	test('listRepos derives currentPage from the cursor when the caller supplies only cursor (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		// A continuation that threads back only the opaque cursor (no `page`) for a numbered-page host that
		// echoes no `currentPage` must report the page encoded in the cursor, not a stuck 1 — otherwise a
		// `currentPage + 1` consumer re-requests the same page forever.
		(
			bb as unknown as {
				getRepositoriesForOrgResult: (
					org: string,
					options?: { cursor?: string },
				) => Promise<IntegrationResult<PagedResult<ProviderRepository>>>;
			}
		).getRepositoriesForOrgResult = () =>
			Promise.resolve({
				value: {
					values: [{ name: 'r', namespace: 'org' } as unknown as ProviderRepository],
					paging: { more: true, cursor: JSON.stringify({ value: 3, type: 'page' }), nextPage: 3 },
				},
			});

		const result = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.Bitbucket,
			org: 'org',
			cursor: JSON.stringify({ value: 2, type: 'page' }),
		});
		assert.equal(result.page.currentPage, 2, 'the page comes from the threaded cursor, not a stuck 1');
		assert.equal(result.cursor, JSON.stringify({ value: 3, type: 'page' }), 'the next-page cursor advances');

		manager.dispose();
	});

	test('listIssuesPage reports Bitbucket issues as unsupported (deprecated in favor of Jira) (#5438)', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bb = await manager.get(GitCloudHostIntegrationId.Bitbucket);
		(bb as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bitbucket.org',
		};

		// Bitbucket Cloud deprecated its issue tracker; it's not an issue provider on this surface. The facade
		// must say so (warning + fetchFailed), not serve the legacy per-repo client or a silent empty page.
		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.Bitbucket,
			repos: [{ namespace: 'ws', name: 'repo' }],
		});
		assert.equal(result.items.length, 0, 'no issues are returned for a non-issue provider');
		assert.equal(result.fetchFailed, true);
		assert.ok(
			result.warnings.some(w => /not supported/i.test(w.message)),
			'issues are reported as unsupported',
		);

		manager.dispose();
	});

	test('listIssuesPage reports Bitbucket Data Center issues as unsupported, like Bitbucket Cloud', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bbs = await manager.get(GitSelfManagedHostIntegrationId.BitbucketServer, 'https://bb.example.com');
		(bbs as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bb.example.com',
		};

		// Bitbucket Data Center has no issue tracker at all (issues live in Jira), and its metadata already
		// declares no issue filters. Both halves of that capability answer have to agree: with `supportsIssues`
		// left at its default `true`, the read reached a provider registering no issue client and surfaced the
		// SDK's own `does not support function: getIssuesForReposFn` as an opaque `kind: 'other'` warning — a
		// different failure shape than Bitbucket Cloud's for the same missing capability.
		for (const repos of [[{ namespace: 'proj', name: 'repo' }], undefined]) {
			const result = await manager.listIssuesPage({
				providerId: GitSelfManagedHostIntegrationId.BitbucketServer,
				...(repos != null ? { repos: repos } : {}),
				domain: 'bb.example.com',
			});
			assert.equal(result.items.length, 0, 'no issues are returned for a non-issue provider');
			assert.equal(result.fetchFailed, true);
			assert.ok(
				result.warnings.some(w => /issues are not supported/i.test(w.message)),
				'issues are reported as unsupported',
			);
			assert.ok(
				!result.warnings.some(w => /does not support function/i.test(w.message)),
				'the SDK-internal failure never reaches the consumer',
			);
		}

		// Same for the broaden fan-out, which must skip the org outright rather than drain every one of its
		// repositories before failing on the issue read.
		const broadened = await manager.broadenIssues({
			orgs: [
				{
					providerId: GitSelfManagedHostIntegrationId.BitbucketServer,
					name: 'proj',
					domain: 'bb.example.com',
				},
			],
		});
		assert.equal(broadened.items.length, 0);
		assert.equal(broadened.fetchFailed, true);
		assert.deepEqual(broadened.broadenedProviderIds, []);
		assert.ok(broadened.warnings.some(w => /issues are not supported/i.test(w.message)));

		manager.dispose();
	});

	test('a provider without discovery hooks reports unsupported, not empty', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const bbs = await manager.get(GitSelfManagedHostIntegrationId.BitbucketServer, 'https://bb.example.com');
		(bbs as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'bb.example.com',
		};

		assert.ok(bbs);
		Object.assign(bbs, { getProviderOrganizationsForUser: undefined, getProviderRepositoriesForOrg: undefined });
		const orgs = await manager.listOrgs({ providerId: GitSelfManagedHostIntegrationId.BitbucketServer });
		assert.equal(orgs.items.length, 0);
		assert.equal(orgs.fetchFailed, true);
		assert.ok(
			orgs.warnings.some(w => /not supported/i.test(w.message)),
			'listOrgs reports discovery unsupported',
		);

		const repos = await manager.listRepos({
			providerId: GitSelfManagedHostIntegrationId.BitbucketServer,
			org: 'any',
		});
		assert.equal(repos.items.length, 0);
		assert.equal(repos.fetchFailed, true);
		assert.ok(
			repos.warnings.some(w => /not supported/i.test(w.message)),
			'listRepos reports discovery unsupported',
		);

		manager.dispose();
	});
});

/**
 * Project-scoped git-host issue reads. Before this, `listIssuesPage` had no `project` and
 * `listIssueTrackerIssuesPage` is gated on `isIssuesIntegration`, so Azure DevOps (a git host) could never ask
 * for "work items in project P". A consumer had to filter the account-wide page client-side, which
 * desynchronizes the filtered `items` from that read's `hasMore`/`currentPage`: an account-wide page holding
 * none of project P's issues reads as "no issues" while `hasMore` is still true.
 */
suite('listIssuesPage project scoping', () => {
	test('forwards org/project to the account-wide core for a host with a project tier', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const azure = await manager.get(GitCloudHostIntegrationId.AzureDevOps);
		(azure as unknown as { _session: ProviderAuthenticationSession })._session = {
			...primarySession('t'),
			domain: 'dev.azure.com',
		};

		let captured: { org?: string; project?: string } | undefined;
		(
			azure as unknown as {
				searchMyIssuesWithTruncationResult: (
					resources: unknown,
					cancellation: unknown,
					connectionId: unknown,
					options?: { org?: string; project?: string },
				) => Promise<IntegrationResult<{ values: IssueShape[]; truncated: boolean }>>;
			}
		).searchMyIssuesWithTruncationResult = (_resources, _cancellation, _connectionId, options) => {
			captured = { org: options?.org, project: options?.project };
			return Promise.resolve({ value: { values: [{ id: 'wi-1' } as unknown as IssueShape], truncated: false } });
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.AzureDevOps,
			org: 'contoso',
			project: 'Proj',
		});
		assert.deepEqual(captured, { org: 'contoso', project: 'Proj' }, 'the scope reaches the provider read');
		assert.equal(result.items.length, 1);
		assert.equal(result.fetchFailed, undefined, 'a scoped read on a supported host is not a failure');

		manager.dispose();
	});

	test('rejects org/project for a host with no project tier instead of returning an unscoped list', async () => {
		const runtime = createFakeRuntime();
		const manager = createIntegrationManager(runtime);
		const gh = await manager.get(GitCloudHostIntegrationId.GitHub);
		(gh as unknown as { _session: ProviderAuthenticationSession })._session = primarySession('t');

		let coreCalled = false;
		(
			gh as unknown as {
				searchMyIssuesWithTruncationResult: () => Promise<
					IntegrationResult<{ values: IssueShape[]; truncated: boolean }>
				>;
			}
		).searchMyIssuesWithTruncationResult = () => {
			coreCalled = true;
			return Promise.resolve({ value: { values: [{ id: 'mine' } as unknown as IssueShape], truncated: false } });
		};

		const result = await manager.listIssuesPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			project: 'Proj',
		});
		assert.equal(coreCalled, false, 'the unscopeable read is never issued');
		assert.deepEqual(result.items, []);
		assert.equal(result.fetchFailed, true);
		assert.equal(result.hasMore, false);
		assert.ok(
			result.warnings.some(
				w => w.kind === 'unsupported' && w.message.includes('Project-scoped issue reads are not supported'),
			),
			'the caller is told the scope was refused, not handed an unscoped page',
		);

		manager.dispose();
	});
});
