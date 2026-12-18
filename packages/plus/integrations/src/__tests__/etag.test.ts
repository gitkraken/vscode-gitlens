import assert from 'node:assert/strict';
import {
	AZURE_WORK_ITEM_DESCRIPTION_FIELDS,
	getAzureWorkItemDescription,
	toAzureWorkItemHtmlFields,
} from '@gitkraken/provider-apis';
import { suite, test } from 'mocha';
import type { IssueShape } from '@gitlens/git/models/issue.js';
import type { PullRequestReviewer, PullRequestShape } from '@gitlens/git/models/pullRequest.js';
import {
	PullRequest,
	PullRequestMergeableState,
	PullRequestMergeQueueState,
	PullRequestReviewDecision,
	PullRequestReviewState,
	PullRequestStatusCheckRollupState,
} from '@gitlens/git/models/pullRequest.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
} from '../constants.js';
import type {
	IssueEtagFields,
	IssueEtagInclude,
	PullRequestEtagFields,
	PullRequestEtagInclude,
} from '../reads/etag.js';
import {
	azureWorkItemDescriptionRule,
	findInvalidIssueEtagInclude,
	issueEtag,
	issueEtagFieldsFromShape,
	issueEtagIncludes,
	linearIssueLabelsRule,
	normalizeIssueEtagIncludes,
	pullRequestCheckRunsEtag,
	pullRequestEtag,
	pullRequestEtagFieldsFromShape,
	pullRequestEtagIncludes,
	pullRequestRevision,
} from '../reads/etag.js';

/**
 * The batch reads' etags: a cheap check answers `unchanged` only when its etag equals the caller's, so the property
 * that matters is that every change-state input moves the etag — a stamp that ignored one would answer `unchanged`
 * for a pull request that changed.
 */

const base: PullRequestEtagFields = {
	state: 'opened',
	isDraft: false,
	updatedDate: new Date('2026-01-01T00:00:00Z'),
	headSha: 'abc',
	mergeableState: PullRequestMergeableState.Mergeable,
	reviewDecision: PullRequestReviewDecision.Approved,
	statusCheckRollupState: PullRequestStatusCheckRollupState.Success,
};

const noIncludes: readonly PullRequestEtagInclude[] = [];
const includeSets: readonly (readonly PullRequestEtagInclude[])[] = [
	noIncludes,
	['mergeable'],
	['reviewDecision'],
	['checks'],
	['mergeable', 'reviewDecision'],
	['mergeable', 'checks'],
	['reviewDecision', 'checks'],
	pullRequestEtagIncludes,
];

suite('pullRequestEtag', () => {
	test('is deterministic: equal fields give equal etags, whatever object holds them', () => {
		for (const includes of includeSets) {
			assert.equal(
				pullRequestEtag({ ...base }, includes),
				pullRequestEtag({ ...base, updatedDate: new Date(base.updatedDate.getTime()) }, includes),
			);
		}
	});

	const changes: [string, Partial<PullRequestEtagFields>][] = [
		['state', { state: 'merged' }],
		['isDraft', { isDraft: true }],
		['isDraft unknown', { isDraft: undefined }],
		['updatedDate', { updatedDate: new Date('2026-01-01T00:00:01Z') }],
		['headSha', { headSha: 'def' }],
		['headSha unknown', { headSha: undefined }],
	];
	for (const [name, change] of changes) {
		test(`a change of ${name} changes the etag, whatever the includes`, () => {
			for (const includes of includeSets) {
				assert.notEqual(pullRequestEtag({ ...base, ...change }, includes), pullRequestEtag(base, includes));
			}
		});
	}

	const includeChanges: [PullRequestEtagInclude, string, Partial<PullRequestEtagFields>][] = [
		['mergeable', 'mergeableState', { mergeableState: PullRequestMergeableState.Conflicting }],
		['mergeable', 'mergeableState unknown', { mergeableState: undefined }],
		['reviewDecision', 'reviewDecision', { reviewDecision: PullRequestReviewDecision.ChangesRequested }],
		['reviewDecision', 'reviewDecision unknown', { reviewDecision: undefined }],
		['checks', 'statusCheckRollupState', { statusCheckRollupState: PullRequestStatusCheckRollupState.Failed }],
		['checks', 'statusCheckRollupState unknown', { statusCheckRollupState: undefined }],
	];
	for (const [include, name, change] of includeChanges) {
		test(`a change of ${name} changes the etag only when '${include}' is listed`, () => {
			for (const includes of includeSets) {
				const changed = pullRequestEtag({ ...base, ...change }, includes);
				const unchanged = pullRequestEtag(base, includes);
				if (includes.includes(include)) {
					assert.notEqual(changed, unchanged, `[${includes.join(', ')}] must see it`);
				} else {
					assert.equal(changed, unchanged, `[${includes.join(', ')}] must not force a full read for it`);
				}
			}
		});
	}

	test('the order of the includes and repeats in them do not change the etag', () => {
		const canonical = pullRequestEtag(base, ['mergeable', 'reviewDecision', 'checks']);
		assert.equal(pullRequestEtag(base, ['checks', 'mergeable', 'reviewDecision']), canonical);
		assert.equal(
			pullRequestEtag(base, ['reviewDecision', 'checks', 'mergeable', 'checks', 'mergeable']),
			canonical,
		);
		assert.equal(pullRequestEtag(base, ['checks', 'checks']), pullRequestEtag(base, ['checks']));
	});

	test('no includes gives the bare `pr1:` form, and a set names its includes in canonical order', () => {
		assert.match(pullRequestEtag(base, []), /^pr1:\[/);
		assert.match(pullRequestEtag(base, ['checks']), /^pr1\+checks:\[/);
		assert.match(pullRequestEtag(base, ['checks', 'mergeable']), /^pr1\+mergeable\+checks:\[/);
		assert.match(
			pullRequestEtag(base, ['checks', 'reviewDecision', 'mergeable']),
			/^pr1\+mergeable\+reviewDecision\+checks:\[/,
		);
	});

	test('two different sets never produce the same etag, even when the values they read are identical', () => {
		const nothing: PullRequestEtagFields = { state: 'opened', updatedDate: base.updatedDate };
		for (const fields of [nothing, base]) {
			const etags = includeSets.map(includes => pullRequestEtag(fields, includes));
			assert.equal(new Set(etags).size, includeSets.length);
		}
		assert.notEqual(pullRequestEtag(nothing, ['mergeable']), pullRequestEtag(nothing, ['checks']));
	});

	test('reads the check rollup off a PullRequest, where the shape has no such field — by name, not by class', () => {
		const pr = new PullRequest(
			{ id: 'github', name: 'GitHub', domain: 'github.com', icon: 'github' },
			{ id: 'octo', name: 'octo' },
			'1',
			'node1',
			'title',
			'https://github.com/o/r/pull/1',
			{ owner: 'o', repo: 'r' },
			'opened',
			new Date(0),
			base.updatedDate,
			undefined,
			undefined,
			PullRequestMergeableState.Mergeable,
			undefined,
			{
				head: { owner: 'o', repo: 'r', branch: 'feature', sha: 'abc', exists: true, url: '' },
				base: { owner: 'o', repo: 'r', branch: 'main', sha: 'base', exists: true, url: '' },
				isCrossRepository: false,
			},
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			PullRequestReviewDecision.Approved,
			undefined,
			undefined,
			undefined,
			PullRequestStatusCheckRollupState.Success,
		);

		assert.deepEqual(pullRequestEtagFieldsFromShape(pr), base);
		assert.deepEqual(
			pullRequestEtagFieldsFromShape({ ...pr } as PullRequestShape),
			base,
			'a copy that is no longer a `PullRequest` instance keeps its rollup',
		);
		const { statusCheckRollupState: _rollup, ...shape } = pr;
		assert.equal(pullRequestEtagFieldsFromShape(shape as PullRequestShape).statusCheckRollupState, undefined);
	});

	test('a revision is appended to the base inputs only when set, and every change of it changes the etag', () => {
		for (const includes of includeSets) {
			const withRevision = pullRequestEtag({ ...base, revision: '0123456789abcdef' }, includes);
			assert.notEqual(withRevision, pullRequestEtag(base, includes));
			assert.notEqual(withRevision, pullRequestEtag({ ...base, revision: 'fedcba9876543210' }, includes));
		}
		assert.equal(
			pullRequestEtag({ ...base, revision: '0123456789abcdef' }, []),
			'pr1:["opened",false,1767225600000,"abc","0123456789abcdef"]',
		);
		assert.equal(
			pullRequestEtag({ ...base, revision: '0123456789abcdef' }, ['mergeable']),
			'pr1+mergeable:["opened",false,1767225600000,"abc","0123456789abcdef","Mergeable"]',
		);
	});

	test('a host without a revision keeps the exact etag it had before revisions existed', () => {
		const pr = gitHubPullRequestShape();
		const fields = pullRequestEtagFieldsFromShape(pr);
		assert.ok(!('revision' in fields), 'a GitHub row carries no revision');
		assert.equal(pullRequestEtag(fields, []), 'pr1:["opened",false,1767225600000,"abc"]');
		assert.equal(
			pullRequestEtag(fields, pullRequestEtagIncludes),
			'pr1+mergeable+reviewDecision+checks:["opened",false,1767225600000,"abc","Mergeable","Approved","success"]',
		);
	});

	test('check runs fold into one fixed-length term, whatever their number and order', () => {
		const runs = (count: number, failing?: number) =>
			Array.from({ length: count }, (_, i) => ({
				id: `a:${1000 + i}`,
				kind: 'check-run' as const,
				name: `check ${i} of a workflow with a long, descriptive name`,
				status: 'completed' as const,
				conclusion: i === failing ? ('failure' as const) : ('success' as const),
			}));
		const etag = (r: ReturnType<typeof runs>) =>
			pullRequestEtag({ ...base, checkRuns: pullRequestCheckRunsEtag(r, false) }, noIncludes);

		const small = etag(runs(150));
		const large = etag(runs(450));
		assert.match(small, /,\["check-runs","[0-9a-f]{16}",150\]\]$/);
		assert.equal(large.length, small.length);
		assert.notEqual(large, small);
		assert.equal(etag(runs(450).reverse()), large, 'the order GitHub lists them in never moves it');
		assert.notEqual(etag(runs(450, 300)), large);
	});

	test('a pull request outside any merge queue keeps the exact etag it had before the queue was read', () => {
		const fields = pullRequestEtagFieldsFromShape(gitHubPullRequestShape());
		assert.ok(!('mergeQueue' in fields), 'a row that is not queued carries no queue');
		assert.equal(pullRequestEtag(fields, []), 'pr1:["opened",false,1767225600000,"abc"]');
		// The include set consumers hold their etags under (e.g. Kepler's `['reviewDecision']`).
		assert.equal(
			pullRequestEtag(fields, ['reviewDecision']),
			'pr1+reviewDecision:["opened",false,1767225600000,"abc","Approved"]',
		);
	});

	test("a queued pull request's etag reads its queue state and enqueue time, whatever the includes", () => {
		const queued: PullRequestEtagFields = {
			...base,
			mergeQueue: {
				state: PullRequestMergeQueueState.AwaitingChecks,
				enqueuedAt: new Date('2026-01-02T00:00:00Z'),
			},
		};
		for (const includes of includeSets) {
			const etag = pullRequestEtag(queued, includes);
			assert.notEqual(etag, pullRequestEtag(base, includes), 'joining the queue');
			assert.notEqual(
				etag,
				pullRequestEtag(
					{ ...queued, mergeQueue: { ...queued.mergeQueue!, state: PullRequestMergeQueueState.Mergeable } },
					includes,
				),
				'moving through the queue',
			);
			assert.notEqual(
				etag,
				pullRequestEtag(
					{ ...queued, mergeQueue: { ...queued.mergeQueue!, enqueuedAt: new Date('2026-01-03T00:00:00Z') } },
					includes,
				),
				'leaving and rejoining the queue',
			);
		}
		assert.equal(
			pullRequestEtag(queued, []),
			'pr1:["opened",false,1767225600000,"abc",["merge-queue","AwaitingChecks",1767312000000]]',
		);
	});

	test('reads the queue state and enqueue time off a queued row, and nothing else of its entry', () => {
		const enqueuedAt = new Date('2026-01-02T00:00:00Z');
		const fields = pullRequestEtagFieldsFromShape(
			gitHubPullRequestShape({
				mergeQueue: {
					state: PullRequestMergeQueueState.Mergeable,
					enqueuedAt: enqueuedAt,
					estimatedMergeAt: new Date('2026-01-02T00:10:00Z'),
					url: 'https://github.com/o/r/queue/main',
				},
			}),
		);
		assert.deepEqual(fields.mergeQueue, { state: PullRequestMergeQueueState.Mergeable, enqueuedAt: enqueuedAt });
	});

	test('a merge-queue removal is read off the row and is part of the etag, whatever the includes', () => {
		const removedAt = new Date('2026-01-02T00:00:00Z');
		const fields = pullRequestEtagFieldsFromShape(
			gitHubPullRequestShape({
				mergeQueueRemoval: { reason: 'failed_checks', removedAt: removedAt },
			}),
		);
		assert.equal(fields.mergeQueueRemovedAt, removedAt);

		for (const includes of includeSets) {
			const etag = pullRequestEtag({ ...base, mergeQueueRemovedAt: removedAt }, includes);
			assert.notEqual(etag, pullRequestEtag(base, includes), 'removed between two checks');
			assert.notEqual(
				etag,
				pullRequestEtag({ ...base, mergeQueueRemovedAt: new Date('2026-01-03T00:00:00Z') }, includes),
				'removed again',
			);
		}
		assert.equal(
			pullRequestEtag({ ...base, mergeQueueRemovedAt: removedAt }, []),
			'pr1:["opened",false,1767225600000,"abc",["merge-queue-removed",1767312000000]]',
		);
	});

	test('a read that selected the merge-queue data marks every etag it computes, whatever the includes', () => {
		for (const includes of includeSets) {
			assert.notEqual(
				pullRequestEtag({ ...base, mergeQueueRead: true }, includes),
				pullRequestEtag(base, includes),
				`never queued, no removal (${includes.join(', ')})`,
			);
		}
		assert.equal(
			pullRequestEtag({ ...base, mergeQueueRead: true }, []),
			'pr1:["opened",false,1767225600000,"abc",["merge-queue-read"]]',
		);

		// After the queue terms, before the includes, so a queued or removed pull request keeps its own terms.
		assert.equal(
			pullRequestEtag(
				{
					...base,
					mergeQueueRead: true,
					mergeQueue: {
						state: PullRequestMergeQueueState.AwaitingChecks,
						enqueuedAt: new Date('2026-01-02T00:00:00Z'),
					},
				},
				[],
			),
			'pr1:["opened",false,1767225600000,"abc",["merge-queue","AwaitingChecks",1767312000000],["merge-queue-read"]]',
		);
		assert.equal(
			pullRequestEtag({ ...base, mergeQueueRead: true, mergeQueueRemovedAt: new Date('2026-01-02T00:00:00Z') }, [
				'reviewDecision',
			]),
			'pr1+reviewDecision:["opened",false,1767225600000,"abc",["merge-queue-removed",1767312000000],["merge-queue-read"],"Approved"]',
		);
	});

	test('a read that did not select the merge-queue data computes the etag it did before the marker existed', () => {
		assert.equal(pullRequestEtag(base, []), 'pr1:["opened",false,1767225600000,"abc"]');
		assert.equal(
			pullRequestEtag(pullRequestEtagFieldsFromShape(gitHubPullRequestShape()), ['reviewDecision']),
			'pr1+reviewDecision:["opened",false,1767225600000,"abc","Approved"]',
		);
	});

	test('a row marks its etag exactly when it carries `mergeQueueRequired`, whatever its value', () => {
		assert.equal(pullRequestEtagFieldsFromShape(gitHubPullRequestShape()).mergeQueueRead, undefined);
		assert.equal(
			pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueueRequired: true })).mergeQueueRead,
			true,
		);
		assert.equal(
			pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueueRequired: false })).mergeQueueRead,
			true,
		);
	});

	test('neither whether the queue is required nor the queue position is an etag input', () => {
		// Only that the row carries the answer is: the marker of a read that selected the merge-queue data.
		assert.equal(
			pullRequestEtag(pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueueRequired: true })), []),
			pullRequestEtag(pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueueRequired: false })), []),
		);

		const entry = {
			state: PullRequestMergeQueueState.Queued,
			enqueuedAt: new Date('2026-01-02T00:00:00Z'),
		};
		assert.equal(
			pullRequestEtag(
				pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueue: { ...entry, position: 1 } })),
				[],
			),
			pullRequestEtag(
				pullRequestEtagFieldsFromShape(gitHubPullRequestShape({ mergeQueue: { ...entry, position: 4 } })),
				[],
			),
		);
	});

	test("a stacked row's merged layers are part of its etag, whatever the includes; a row without them keeps its etag", () => {
		const stack = { id: 'S_1', number: 7, size: 3, position: 3, baseRef: 'main' };
		const etagOf = (mergedLayers: number | undefined, includes: readonly PullRequestEtagInclude[]) =>
			pullRequestEtag(
				pullRequestEtagFieldsFromShape(
					gitHubPullRequestShape({ stack: { ...stack, mergedLayers: mergedLayers } }),
				),
				includes,
			);

		for (const includes of includeSets) {
			assert.notEqual(etagOf(1, includes), etagOf(0, includes), `a lower layer merged (${includes.join(', ')})`);
			assert.notEqual(etagOf(2, includes), etagOf(1, includes), `another merged (${includes.join(', ')})`);
		}
		assert.equal(etagOf(1, []), 'pr1:["opened",false,1767225600000,"abc",["stack-merged-layers",1]]');

		assert.equal(etagOf(undefined, []), 'pr1:["opened",false,1767225600000,"abc"]', 'a stack read without them');
		assert.equal(
			pullRequestEtag(pullRequestEtagFieldsFromShape(gitHubPullRequestShape()), ['reviewDecision']),
			'pr1+reviewDecision:["opened",false,1767225600000,"abc","Approved"]',
			'an unstacked row',
		);
	});

	test('an Azure DevOps or Azure DevOps Server row carries the revision of its own fields; no other host does', () => {
		for (const providerId of [
			GitCloudHostIntegrationId.AzureDevOps,
			GitSelfManagedHostIntegrationId.AzureDevOpsServer,
		]) {
			const pr = gitHubPullRequestShape({
				provider: { id: providerId, name: 'Azure', domain: 'dev.azure.com', icon: 'azdo' },
			});
			const fields = pullRequestEtagFieldsFromShape(pr);
			assert.equal(fields.revision, pullRequestRevision(pr), providerId);
			assert.match(pullRequestEtag(fields, []), /^pr1:\["opened",false,1767225600000,"abc","[0-9a-f]{16}"\]$/);
		}
		for (const providerId of [
			GitCloudHostIntegrationId.GitHub,
			GitCloudHostIntegrationId.GitLab,
			GitCloudHostIntegrationId.Bitbucket,
			GitSelfManagedHostIntegrationId.BitbucketServer,
			GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
			GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
		]) {
			const pr = gitHubPullRequestShape({
				provider: { id: providerId, name: 'Host', domain: 'example.com', icon: 'x' },
			});
			assert.equal(pullRequestEtagFieldsFromShape(pr).revision, undefined, providerId);
		}
	});
});

suite('pullRequestRevision', () => {
	const reviewer = (id: string, state: PullRequestReviewState): PullRequestReviewer => ({
		reviewer: { id: id, name: `name of ${id}` },
		state: state,
	});
	const source = {
		title: 'Title',
		body: 'Body',
		refs: { base: { branch: 'main' } },
		reviewRequests: [reviewer('a', PullRequestReviewState.ReviewRequested)],
		latestReviews: [
			reviewer('b', PullRequestReviewState.Approved),
			reviewer('c', PullRequestReviewState.ChangesRequested),
		],
	};

	test('is a 64-bit hex hash, and is deterministic', () => {
		assert.match(pullRequestRevision(source), /^[0-9a-f]{16}$/);
		assert.equal(pullRequestRevision({ ...source }), pullRequestRevision(source));
	});

	const changes: [string, Partial<typeof source> & Record<string, unknown>][] = [
		['the title', { title: 'Retitled' }],
		['the description', { body: 'Edited' }],
		['the description removed', { body: undefined }],
		['the target branch', { refs: { base: { branch: 'release' } } }],
		[
			'a reviewer added',
			{ reviewRequests: [...source.reviewRequests, reviewer('d', PullRequestReviewState.ReviewRequested)] },
		],
		['a reviewer removed', { latestReviews: [source.latestReviews[0]] }],
		['a vote', { latestReviews: [source.latestReviews[0], reviewer('c', PullRequestReviewState.Approved)] }],
		[
			'a request answered',
			{
				reviewRequests: [],
				latestReviews: [...source.latestReviews, reviewer('a', PullRequestReviewState.Approved)],
			},
		],
		['reviews never read', { reviewRequests: undefined, latestReviews: undefined }],
	];
	for (const [name, change] of changes) {
		test(`a change of ${name} changes the revision`, () => {
			assert.notEqual(pullRequestRevision({ ...source, ...change }), pullRequestRevision(source));
		});
	}

	test("reads only each reviewer's id and state, in no particular order", () => {
		assert.equal(
			pullRequestRevision({
				...source,
				latestReviews: [
					{ ...source.latestReviews[1], reviewer: { id: 'c', name: 'renamed', avatarUrl: 'x' } },
					source.latestReviews[0],
				],
			}),
			pullRequestRevision(source),
		);
	});
});

suite('issueEtag', () => {
	const issueBase: IssueEtagFields = { state: 'opened', updatedDate: new Date('2026-01-01T00:00:00Z') };

	test('is deterministic', () => {
		assert.equal(
			issueEtag({ ...issueBase }, []),
			issueEtag({ ...issueBase, updatedDate: new Date(issueBase.updatedDate) }, []),
		);
		assert.match(issueEtag(issueBase, []), /^is1:/);
	});

	test('a change of state or updatedDate changes the etag', () => {
		assert.notEqual(issueEtag({ ...issueBase, state: 'closed' }, []), issueEtag(issueBase, []));
		assert.notEqual(issueEtag({ ...issueBase, updatedDate: new Date(1) }, []), issueEtag(issueBase, []));
	});

	test('no includes gives the exact `is1:` form etags had before includes existed', () => {
		assert.equal(issueEtag(issueBase, []), 'is1:["opened",1767225600000]');
		assert.equal(issueEtag({ ...issueBase, thumbsUpCount: 3 }, []), 'is1:["opened",1767225600000]');
	});

	test("a Linear row's etag lists its sync links, or marks them unknown; no other provider's changes", () => {
		const shapeOf = (providerId: string, syncedWith?: unknown[]) =>
			({ ...issueBase, provider: { id: providerId }, syncedWith: syncedWith }) as unknown as IssueShape;

		assert.equal(
			issueEtag(
				issueEtagFieldsFromShape(
					shapeOf(IssuesCloudHostIntegrationId.Linear, [
						{ provider: 'github', id: '6063246475' },
						{ provider: 'github', id: '6063246474', owner: 'acme', repo: 'web', number: 1 },
					]),
				),
				[],
			),
			'is1:["opened",1767225600000,2,["labels"],["synced-with","6063246474:acme/web#1","6063246475:"]]',
		);
		assert.equal(
			issueEtag(issueEtagFieldsFromShape(shapeOf(IssuesCloudHostIntegrationId.Linear)), []),
			'is1:["opened",1767225600000,2,["labels"],"synced-with:unknown"]',
		);
		assert.equal(
			issueEtag(issueEtagFieldsFromShape(shapeOf(IssuesCloudHostIntegrationId.Jira, [])), []),
			'is1:["opened",1767225600000]',
		);
	});

	test("a Linear row's etag adds the rule its labels are read by, so one held from before labels were read misses", () => {
		const shapeOf = (providerId: string) =>
			({ ...issueBase, provider: { id: providerId }, syncedWith: [] }) as unknown as IssueShape;
		const fields = issueEtagFieldsFromShape(shapeOf(IssuesCloudHostIntegrationId.Linear));

		assert.equal(fields.labelsRule, linearIssueLabelsRule);
		assert.equal(linearIssueLabelsRule, 2);
		assert.notEqual(issueEtag(fields, []), issueEtag({ ...fields, labelsRule: 1 }, []));
		assert.equal(issueEtagFieldsFromShape(shapeOf(IssuesCloudHostIntegrationId.Jira)).labelsRule, undefined);
	});

	// #6593: Linear keeps an issue's update time when one of its labels is renamed.
	test("a Linear row's etag lists its labels by name and color, sorted; no other provider's changes", () => {
		const shapeOf = (providerId: string, labels: unknown[]) =>
			({ ...issueBase, provider: { id: providerId }, syncedWith: [], labels: labels }) as unknown as IssueShape;
		const etagOf = (providerId: string, labels: unknown[]) =>
			issueEtag(issueEtagFieldsFromShape(shapeOf(providerId, labels)), []);
		const labels = [{ name: 'ui', color: '#0000ff' }, { name: 'bug' }];

		assert.equal(
			etagOf(IssuesCloudHostIntegrationId.Linear, labels),
			'is1:["opened",1767225600000,2,["labels","[\\"bug\\",null]","[\\"ui\\",\\"#0000ff\\"]"],["synced-with"]]',
		);
		assert.equal(
			etagOf(IssuesCloudHostIntegrationId.Linear, labels.toReversed()),
			etagOf(IssuesCloudHostIntegrationId.Linear, labels),
		);
		assert.notEqual(
			etagOf(IssuesCloudHostIntegrationId.Linear, [{ name: 'ui', color: '#00ff00' }, { name: 'bug' }]),
			etagOf(IssuesCloudHostIntegrationId.Linear, labels),
		);
		assert.equal(etagOf(IssuesCloudHostIntegrationId.Jira, labels), 'is1:["opened",1767225600000]');
	});

	test("an Azure DevOps row's etag adds the rule its body is read by, so one held from before the rule misses; no other provider's changes", () => {
		const shapeOf = (providerId: string) =>
			({ ...issueBase, provider: { id: providerId } }) as unknown as IssueShape;
		for (const providerId of [
			GitCloudHostIntegrationId.AzureDevOps,
			GitSelfManagedHostIntegrationId.AzureDevOpsServer,
		]) {
			const fields = issueEtagFieldsFromShape(shapeOf(providerId));
			assert.equal(issueEtag(fields, []), 'is1:["opened",1767225600000,1,1]', providerId);
			assert.notEqual(issueEtag(fields, []), issueEtag(issueBase, []), providerId);
		}
		for (const providerId of [GitCloudHostIntegrationId.GitHub, IssuesCloudHostIntegrationId.Jira]) {
			assert.equal(
				issueEtag(issueEtagFieldsFromShape(shapeOf(providerId)), []),
				'is1:["opened",1767225600000]',
				providerId,
			);
		}
	});

	test('an Azure DevOps work item that names someone but got no viewer never compares unchanged (gitkraken/kepler#4291)', () => {
		const row = (viewer?: { id: string }, author?: { id: string }) =>
			({
				...issueBase,
				provider: { id: GitCloudHostIntegrationId.AzureDevOps },
				author: author,
				assignees: [],
				viewer: viewer,
			}) as unknown as IssueShape;
		// What the cheap check computes: a full row read today would carry its organization's viewer.
		const cheap = issueEtag({ ...issueBase, descriptionRule: 1, viewerRule: 1 }, []);

		assert.equal(issueEtag(issueEtagFieldsFromShape(row({ id: 'org-me' }, { id: 'org-me' })), []), cheap);
		assert.equal(issueEtag(issueEtagFieldsFromShape(row()), []), cheap, 'a row naming no one needs no viewer');
		assert.notEqual(
			issueEtag(issueEtagFieldsFromShape(row(undefined, { id: 'org-me' })), []),
			cheap,
			"read while its organization's identity couldn't be: read in full again",
		);
		// A row held from before the viewer was set, under the description rule alone.
		assert.notEqual(issueEtag({ ...issueBase, descriptionRule: 1 }, []), cheap);
	});

	/**
	 * provider-apis owns the rule `azureWorkItemDescriptionRule` versions, so a bump of that package can change which
	 * field a work item's body comes from without anything here moving. When this fails, bump the rule with the pins.
	 */
	test('pins the Azure DevOps description rule its etag version names', () => {
		assert.equal(azureWorkItemDescriptionRule, 1);
		assert.deepEqual(
			AZURE_WORK_ITEM_DESCRIPTION_FIELDS.map(f => f.referenceName),
			[
				'System.Description',
				'Microsoft.VSTS.TCM.ReproSteps',
				'Microsoft.VSTS.Common.AcceptanceCriteria',
				'Microsoft.VSTS.CMMI.Symptom',
			],
		);
		// Custom fields first, then the remaining built-in ones, each by reference name; never a preferred field, a
		// Test Case data field or a non-html one.
		assert.deepEqual(
			toAzureWorkItemHtmlFields([
				{ referenceName: 'Microsoft.VSTS.Common.Resolution', name: 'Resolution', type: 'html' },
				{ referenceName: 'Custom.Notes', name: 'Notes', type: 'html' },
				{ referenceName: 'Custom.Details', name: 'Details', type: 'html' },
				{ referenceName: 'Custom.Plain', name: 'Plain', type: 'string' },
				{ referenceName: 'Microsoft.VSTS.TCM.Steps', name: 'Steps', type: 'html' },
				{ referenceName: 'System.Description', name: 'Description', type: 'html' },
			]).map(f => f.referenceName),
			['Custom.Details', 'Custom.Notes', 'Microsoft.VSTS.Common.Resolution'],
		);
		// Markup that shows nothing doesn't count, but an emptied Description is still the body when nothing else is.
		assert.equal(
			getAzureWorkItemDescription({
				'System.Description': '<div>&nbsp;</div>',
				'Microsoft.VSTS.TCM.ReproSteps': '<p>Steps</p>',
			})?.field.referenceName,
			'Microsoft.VSTS.TCM.ReproSteps',
		);
		assert.deepEqual(getAzureWorkItemDescription({ 'System.Description': '<div></div>' }), {
			value: '<div></div>',
			field: { referenceName: 'System.Description', name: 'Description' },
		});
	});

	test("'reactions' names itself in the prefix and adds the thumbs-up count, `null` when the row has none", () => {
		assert.equal(
			issueEtag({ ...issueBase, thumbsUpCount: 3 }, ['reactions']),
			'is1+reactions:["opened",1767225600000,3]',
		);
		assert.equal(
			issueEtag({ ...issueBase, thumbsUpCount: 0 }, ['reactions']),
			'is1+reactions:["opened",1767225600000,0]',
		);
		assert.equal(issueEtag(issueBase, ['reactions']), 'is1+reactions:["opened",1767225600000,null]');
	});

	test("a change of the thumbs-up count changes the etag only when 'reactions' is listed", () => {
		for (const [from, to] of [
			[0, 1],
			[2, 3],
			[undefined, 0],
		]) {
			const before = { ...issueBase, thumbsUpCount: from };
			const after = { ...issueBase, thumbsUpCount: to };
			assert.equal(issueEtag(after, []), issueEtag(before, []), `${from} -> ${to} without the include`);
			assert.notEqual(issueEtag(after, ['reactions']), issueEtag(before, ['reactions']), `${from} -> ${to}`);
		}
	});

	test('the order of the includes and repeats in them do not change the etag', () => {
		const once = issueEtag({ ...issueBase, thumbsUpCount: 2 }, ['reactions']);
		assert.equal(issueEtag({ ...issueBase, thumbsUpCount: 2 }, ['reactions', 'reactions']), once);
		assert.deepEqual(normalizeIssueEtagIncludes(['reactions', 'reactions']), ['reactions']);
		assert.deepEqual(normalizeIssueEtagIncludes([]), []);
	});

	test('two different sets never produce the same etag, even when the values they read are identical', () => {
		for (const fields of [issueBase, { ...issueBase, thumbsUpCount: 1 }]) {
			const sets: readonly (readonly IssueEtagInclude[])[] = [[], issueEtagIncludes];
			const etags = sets.map(includes => issueEtag(fields, includes));
			assert.equal(new Set(etags).size, 2);
		}
	});

	test('an unknown include is found, and a known one is not', () => {
		assert.equal(findInvalidIssueEtagInclude(['reactions']), undefined);
		assert.equal(findInvalidIssueEtagInclude([]), undefined);
		assert.equal(findInvalidIssueEtagInclude(['reactions', 'votes']), 'votes');
		assert.equal(findInvalidIssueEtagInclude(['mergeable']), 'mergeable');
	});

	test('reads its fields off an issue shape', () => {
		const issue = { id: '1', state: 'closed', updatedDate: new Date(5), title: 'x' } as unknown as IssueShape;
		assert.deepEqual(issueEtagFieldsFromShape(issue), { state: 'closed', updatedDate: new Date(5) });
	});

	test('reads the thumbs-up count only off a row whose read fetched reactions', () => {
		const row = (providerId: string, projection: string | undefined, thumbsUpCount: number | undefined) =>
			({
				id: '1',
				provider: { id: providerId, name: providerId, domain: 'example.com', icon: 'x' },
				state: 'opened',
				updatedDate: new Date(5),
				thumbsUpCount: thumbsUpCount,
				projection: projection,
			}) as unknown as IssueShape;

		const fetched: [string, number][] = [
			[GitCloudHostIntegrationId.GitHub, 4],
			[GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, 0],
			[GitCloudHostIntegrationId.GitLab, 2],
			[GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted, 1],
		];
		for (const [providerId, count] of fetched) {
			assert.equal(issueEtagFieldsFromShape(row(providerId, 'batch', count)).thumbsUpCount, count, providerId);
		}

		// A tracker's votes and Azure DevOps' placeholder are not reactions; an untagged row's read is unknown.
		const ignored: [string, string | undefined][] = [
			[IssuesCloudHostIntegrationId.Jira, 'batch'],
			[IssuesCloudHostIntegrationId.Linear, 'batch'],
			[GitCloudHostIntegrationId.AzureDevOps, 'batch'],
			[GitCloudHostIntegrationId.GitHub, undefined],
		];
		for (const [providerId, projection] of ignored) {
			const fields = issueEtagFieldsFromShape(row(providerId, projection, 7));
			assert.ok(!('thumbsUpCount' in fields), `${providerId} (${projection})`);
		}
	});

	test('a missing or unparseable date never throws, and never matches a real one', () => {
		for (const updatedDate of [undefined, new Date(Number.NaN)]) {
			const fields = { ...issueBase, updatedDate: updatedDate as unknown as Date };
			assert.doesNotThrow(() => issueEtag(fields, []));
			assert.doesNotThrow(() =>
				pullRequestEtag({ state: 'opened', updatedDate: fields.updatedDate }, pullRequestEtagIncludes),
			);
			assert.notEqual(issueEtag(fields, []), issueEtag(issueBase, []));
		}
	});
});

function gitHubPullRequestShape(
	overrides?: Partial<
		Pick<PullRequestShape, 'provider' | 'mergeQueue' | 'mergeQueueRequired' | 'mergeQueueRemoval' | 'stack'>
	>,
): PullRequestShape {
	const pr = new PullRequest(
		{ id: 'github', name: 'GitHub', domain: 'github.com', icon: 'github' },
		{ id: 'octo', name: 'octo' },
		'1',
		'node1',
		'title',
		'https://github.com/o/r/pull/1',
		{ owner: 'o', repo: 'r' },
		'opened',
		new Date(0),
		base.updatedDate,
		undefined,
		undefined,
		PullRequestMergeableState.Mergeable,
		undefined,
		{
			head: { owner: 'o', repo: 'r', branch: 'feature', sha: 'abc', exists: true, url: '' },
			base: { owner: 'o', repo: 'r', branch: 'main', sha: 'base', exists: true, url: '' },
			isCrossRepository: false,
		},
		false,
		undefined,
		undefined,
		undefined,
		undefined,
		PullRequestReviewDecision.Approved,
		undefined,
		undefined,
		undefined,
		PullRequestStatusCheckRollupState.Success,
	);
	// A copy that keeps the class's getters, as `stampNativePullRequest` copies a row.
	return overrides != null ? Object.assign(Object.create(PullRequest.prototype) as PullRequest, pr, overrides) : pr;
}
