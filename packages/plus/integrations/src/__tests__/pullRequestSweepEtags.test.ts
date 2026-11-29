import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { PagedResult } from '@gitlens/utils/paging.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import type { IntegrationResult } from '../models/publicIntegration.js';
import { PagingMode } from '../providers/metadata.js';
import type { ProviderPullRequest } from '../providers/models.js';
import type { PullRequestEtagFields, PullRequestEtagInclude } from '../reads/etag.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { connectedGitHub, providerPr, stubApi } from './sweepHelpers.js';

suite('pull request sweep etags (#6372)', () => {
	const etagIncludes: PullRequestEtagInclude[] = ['mergeable', 'reviewDecision'];
	const row = () =>
		providerPr('hello-7', {
			number: 7,
			updatedDate: new Date(1_000),
			repository: { id: 'repo-hello', name: 'hello', owner: { login: 'octocat' }, remoteInfo: null },
		});

	test('an etag from a sweep row makes the batch read answer unchanged without a full read', async () => {
		const { manager, gh } = await connectedGitHub(createFakeRuntime());
		const target = gh as unknown as {
			getMyPullRequestsForUserResult: () => Promise<IntegrationResult<PagedResult<ProviderPullRequest>>>;
			getPullRequestsEtagFieldsResult: (...args: unknown[]) => Promise<unknown>;
			getPullRequestsBatchResult: (...args: unknown[]) => Promise<unknown>;
		};
		target.getMyPullRequestsForUserResult = () =>
			Promise.resolve({ value: { values: [row()], paging: { more: false, cursor: '{}' } } });

		const swept = await manager.sweepPullRequests({
			providerIds: [GitCloudHostIntegrationId.GitHub],
			includeReviews: true,
			etagIncludes: etagIncludes,
		});
		const swept0 = swept.items[0];
		assert.ok(swept0.etag != null);

		let fullReads = 0;
		target.getPullRequestsBatchResult = () => {
			fullReads++;
			return Promise.resolve({ value: [] });
		};
		target.getPullRequestsEtagFieldsResult = () =>
			Promise.resolve({
				value: [
					{
						status: 'fulfilled',
						value: {
							state: swept0.state,
							isDraft: swept0.isDraft,
							updatedDate: swept0.updatedDate,
							headSha: swept0.refs?.head.sha,
							mergeableState: swept0.mergeableState,
							reviewDecision: swept0.reviewDecision,
						} satisfies PullRequestEtagFields,
					},
				],
			});

		const batch = await manager.getPullRequestsBatch({
			providerId: GitCloudHostIntegrationId.GitHub,
			targets: [{ key: 'a', owner: 'octocat', repo: 'hello', number: 7, etag: swept0.etag }],
			etagIncludes: etagIncludes,
		});

		assert.deepEqual(
			batch.items.map(i => [i.key, i.unchanged]),
			[['a', true]],
		);
		assert.equal(fullReads, 0);

		manager.dispose();
	});

	test('a repo-scoped GitHub sweep gives rows no etag', async () => {
		const { manager, gh } = await connectedGitHub(createFakeRuntime());
		stubApi(gh, {
			isRepoIdsInput: () => false,
			getProviderPullRequestsPagingMode: () => PagingMode.Repos,
			getPullRequestsForRepos: () =>
				Promise.resolve({
					values: [row()],
					paging: { more: false, cursor: '{}' },
				} satisfies PagedResult<ProviderPullRequest>),
		});

		const result = await manager.sweepPullRequests({
			providerIds: [GitCloudHostIntegrationId.GitHub],
			repos: [{ namespace: 'octocat', name: 'hello' }],
			etagIncludes: etagIncludes,
		});

		assert.equal(result.items.length, 1);
		assert.equal(result.items[0].etag, undefined);

		manager.dispose();
	});

	test('an unknown include refuses the target with the batch read warning', async () => {
		const { manager } = await connectedGitHub(createFakeRuntime());
		const options = { etagIncludes: ['bogus' as PullRequestEtagInclude] };

		const swept = await manager.sweepPullRequests({ providerIds: [GitCloudHostIntegrationId.GitHub], ...options });
		const batch = await manager.getPullRequestsBatch({
			providerId: GitCloudHostIntegrationId.GitHub,
			targets: [{ key: 'a', owner: 'octocat', repo: 'hello', number: 7 }],
			...options,
		});

		assert.equal(swept.items.length, 0);
		assert.equal(swept.fetchFailed, true);
		assert.ok(swept.warnings.length > 0);
		assert.equal(swept.warnings[0].message, batch.warnings[0].message);

		manager.dispose();
	});
});
