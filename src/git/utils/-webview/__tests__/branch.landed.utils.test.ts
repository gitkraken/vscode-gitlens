import * as assert from 'assert';
import * as sinon from 'sinon';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { PullRequest, PullRequestStackLayer } from '@gitlens/git/models/pullRequest.js';
import type { GitBranchReference } from '@gitlens/git/models/reference.js';
import type { Container } from '../../../../container.js';
import type { OverviewBranchLanded, OverviewBranchMergeTarget } from '../../../../webviews/shared/overviewBranches.js';
import {
	getBranchLandedDeleteContext,
	getBranchLandedStatus,
	getMergedPullRequestCleanupStatus,
	getMergedStackCleanupBranches,
	getPullRequestBranchLandedStatus,
	hasMergedPullRequest,
} from '../branch.landed.utils.js';

const tip = 'aaa';

function localBranch(overrides?: { upstream?: { missing: boolean; ahead: number } | null }): GitBranch {
	const upstream = overrides?.upstream === undefined ? { missing: false, ahead: 0 } : overrides.upstream;
	return {
		repoPath: '/repo',
		id: '/repo|heads/feature',
		name: 'feature',
		ref: 'feature',
		nameWithoutRemote: 'feature',
		trackingWithoutRemote: upstream != null ? 'feature' : undefined,
		sha: tip,
		current: false,
		remote: false,
		detached: false,
		remoteName: 'origin',
		upstream:
			upstream != null
				? { name: 'origin/feature', missing: upstream.missing, state: { ahead: upstream.ahead, behind: 0 } }
				: undefined,
	} as unknown as GitBranch;
}

function pullRequest(state: PullRequest['state'], headSha?: string): PullRequest {
	return {
		id: '1',
		url: 'https://example.com/o/r/pull/1',
		state: state,
		refs: headSha != null ? { head: { sha: headSha }, base: { branch: 'main' } } : undefined,
	} as unknown as PullRequest;
}

suite('git/-webview/branch.landed.utils', () => {
	suite('hasMergedPullRequest', () => {
		test('stays lazy while the pull request is open', async () => {
			let byNameRead = false;
			const merged = await hasMergedPullRequest(
				localBranch({ upstream: { missing: false, ahead: 1 } }),
				() => Promise.resolve(pullRequest('opened')),
				() => {
					byNameRead = true;
					return Promise.resolve([pullRequest('merged')]);
				},
			);
			assert.strictEqual(merged, false);
			assert.strictEqual(byNameRead, false);
		});

		test('computes once the pull request merged', async () => {
			const merged = await hasMergedPullRequest(
				localBranch({ upstream: { missing: false, ahead: 0 } }),
				() => Promise.resolve(pullRequest('merged')),
				() => Promise.resolve(undefined),
			);
			assert.strictEqual(merged, true);
		});

		test('computes for a merged pull request found by head name when the branch is ahead', async () => {
			const merged = await hasMergedPullRequest(
				localBranch({ upstream: { missing: false, ahead: 2 } }),
				() => Promise.resolve(undefined),
				() => Promise.resolve([pullRequest('opened'), pullRequest('merged')]),
			);
			assert.strictEqual(merged, true);
		});

		test('reads by head name only when the branch is ahead', async () => {
			let byNameRead = false;
			const merged = await hasMergedPullRequest(
				localBranch({ upstream: { missing: false, ahead: 0 } }),
				() => Promise.resolve(undefined),
				() => {
					byNameRead = true;
					return Promise.resolve([pullRequest('merged')]);
				},
			);
			assert.strictEqual(merged, false);
			assert.strictEqual(byNameRead, false);
		});
	});

	suite('getBranchLandedStatus', () => {
		let cachedPullRequest: PullRequest | undefined;
		let gitCalls: Record<string, sinon.SinonStub>;
		let getMergeTarget: sinon.SinonStub;
		let getBranchMergedStatus: sinon.SinonStub;
		let validateReference: sinon.SinonStub;
		let container: Container;

		setup(() => {
			cachedPullRequest = undefined;

			const remoteWithoutIntegration = {
				name: 'origin',
				provider: { id: 'test', repoDesc: { owner: 'o', name: 'r' } },
				urls: [],
			};

			getMergeTarget = sinon.stub().resolves({ ref: 'origin/main', forkPoint: 'fff', tier: 'default' });
			getBranchMergedStatus = sinon.stub().resolves({ merged: false });
			validateReference = sinon.stub().resolves(undefined);
			const getBranch = sinon.stub().resolves({
				id: '/repo|remotes/origin/main',
				name: 'origin/main',
				nameWithoutRemote: 'main',
				sha: 'mmm',
				remote: true,
			});
			const getBaseBranchName = sinon.stub().resolves(undefined);
			const getDefaultBranchName = sinon.stub().resolves('origin/main');
			const getLeftRightCommitCount = sinon.stub().resolves({ left: 0, right: 1 });
			const getReflogEntries = sinon.stub().resolves(undefined);
			gitCalls = {
				getMergeTarget: getMergeTarget,
				getBranch: getBranch,
				getBaseBranchName: getBaseBranchName,
				getDefaultBranchName: getDefaultBranchName,
				getBranchMergedStatus: getBranchMergedStatus,
				getLeftRightCommitCount: getLeftRightCommitCount,
				validateReference: validateReference,
				getReflogEntries: getReflogEntries,
			};

			const svc = {
				branches: {
					getMergeTarget: getMergeTarget,
					getBranch: getBranch,
					getBaseBranchName: getBaseBranchName,
					getDefaultBranchName: getDefaultBranchName,
					getBranchMergedStatus: getBranchMergedStatus,
				},
				commits: { getLeftRightCommitCount: getLeftRightCommitCount },
				refs: { validateReference: validateReference, getReflogEntries: getReflogEntries },
				remotes: { getRemote: sinon.stub().resolves(remoteWithoutIntegration) },
			};
			container = {
				git: { getRepositoryService: () => svc },
				cache: {
					peekPullRequestForBranch: () => cachedPullRequest,
					peekPullRequestForSha: () => cachedPullRequest,
				},
			} as unknown as Container;
		});

		teardown(() => {
			sinon.restore();
		});

		function assertNoGit(): void {
			for (const [name, call] of Object.entries(gitCalls)) {
				assert.strictEqual(call.callCount, 0, `${name} was called`);
			}
		}

		test('answers nothing for a remote branch', async () => {
			const branch = { ...localBranch(), remote: true } as unknown as GitBranch;

			assert.strictEqual(await getBranchLandedStatus(container, branch), undefined);
			assertNoGit();
		});

		test('answers nothing for a detached head', async () => {
			const branch = { ...localBranch(), detached: true } as unknown as GitBranch;

			assert.strictEqual(await getBranchLandedStatus(container, branch), undefined);
			assertNoGit();
		});

		test('cachedOnly runs no git when no pull request is cached', async () => {
			const result = await getBranchLandedStatus(container, localBranch(), { cachedOnly: true });

			assert.strictEqual(result, undefined);
			assertNoGit();
		});

		test('cachedOnly runs no git when the cached pull request is open', async () => {
			cachedPullRequest = pullRequest('opened', tip);

			const result = await getBranchLandedStatus(container, localBranch(), { cachedOnly: true });

			assert.strictEqual(result, undefined);
			assertNoGit();
		});

		test('cachedOnly runs the verdict for a merged cached pull request, without the merged check', async () => {
			cachedPullRequest = pullRequest('merged', tip);

			const result = await getBranchLandedStatus(container, localBranch(), { cachedOnly: true });

			assert.strictEqual(getMergeTarget.callCount, 1);
			assert.strictEqual(result?.landed?.via, 'pr');
			assert.strictEqual(result.landed.tipSha, tip);
			assert.strictEqual(getBranchMergedStatus.callCount, 0);
		});

		test('cachedOnly never runs the merged check, even when the pull request cannot decide', async () => {
			const headMissingLocally = 'bbb';
			cachedPullRequest = pullRequest('merged', headMissingLocally);

			const result = await getBranchLandedStatus(container, localBranch(), { cachedOnly: true });

			assert.strictEqual(validateReference.callCount, 1);
			assert.notStrictEqual(result, undefined);
			assert.strictEqual(result?.landed, undefined);
			assert.strictEqual(result?.mergedStatus, undefined);
			assert.strictEqual(getBranchMergedStatus.callCount, 0);
		});

		test('runs no git on a live upstream whose pull request is open', async () => {
			const result = await getBranchLandedStatus(container, localBranch(), {
				associatedPullRequest: Promise.resolve(pullRequest('opened', tip)),
			});

			assert.strictEqual(result, undefined);
			assertNoGit();
		});

		test('runs the full verdict on a gone upstream', async () => {
			const result = await getBranchLandedStatus(
				container,
				localBranch({ upstream: { missing: true, ahead: 0 } }),
				{
					associatedPullRequest: Promise.resolve(undefined),
				},
			);

			assert.strictEqual(result?.name, 'origin/main');
			assert.strictEqual(getBranchMergedStatus.callCount, 1);
		});
	});

	suite('getBranchLandedDeleteContext', () => {
		const container = {} as unknown as Container;

		function landedStatus(
			landed: OverviewBranchLanded,
			mergedStatus?: OverviewBranchMergeTarget['mergedStatus'],
		): OverviewBranchMergeTarget {
			return {
				repoPath: '/repo',
				id: '/repo|remotes/origin/main',
				sha: 'mmm',
				name: 'origin/main',
				mergedStatus: mergedStatus,
				landed: landed,
				targetBranch: 'origin/main',
				baseBranch: undefined,
				defaultBranch: undefined,
			};
		}

		test('maps a merged pull request to PR evidence for the tip', async () => {
			const context = await getBranchLandedDeleteContext(
				container,
				localBranch(),
				landedStatus({
					via: 'pr',
					confidence: 'highest',
					pullRequest: { id: '17', url: 'https://example.com/o/r/pull/17' },
					tipSha: tip,
				}),
			);
			assert.deepStrictEqual(context, {
				evidence: { mergedPullRequest: { id: '17', sha: tip } },
				mergeTargetName: 'origin/main',
			});
		});

		test('answers nothing for PR evidence without its pull request', async () => {
			const context = await getBranchLandedDeleteContext(
				container,
				localBranch(),
				landedStatus({ via: 'pr', confidence: 'highest', tipSha: tip }),
			);
			assert.strictEqual(context, undefined);
		});

		test('maps git evidence to its confidence and the merge target', async () => {
			const context = await getBranchLandedDeleteContext(
				container,
				localBranch(),
				landedStatus({ via: 'git', confidence: 'medium', tipSha: tip }, { merged: true, confidence: 'medium' }),
			);
			assert.deepStrictEqual(context, {
				evidence: { mergedByGit: { confidence: 'medium', sha: tip } },
				mergeTargetName: 'origin/main',
			});
		});

		test("names the target's local branch when only it has the work", async () => {
			const localBranchOnly = { name: 'main', ref: 'main', refType: 'branch' } as unknown as GitBranchReference;
			const context = await getBranchLandedDeleteContext(
				container,
				localBranch(),
				landedStatus(
					{ via: 'git', confidence: 'highest', tipSha: tip },
					{ merged: true, confidence: 'highest', localBranchOnly: localBranchOnly },
				),
			);
			assert.deepStrictEqual(context, {
				evidence: { mergedByGit: { confidence: 'highest', sha: tip } },
				mergeTargetName: 'main',
			});
		});

		test('answers nothing when the verdict was for another tip', async () => {
			for (const landed of [
				{
					via: 'pr',
					confidence: 'highest',
					pullRequest: { id: '17', url: 'https://example.com/o/r/pull/17' },
					tipSha: 'old',
				},
				{ via: 'git', confidence: 'highest', tipSha: 'old' },
				{ via: 'git', confidence: 'highest' },
			] satisfies OverviewBranchLanded[]) {
				const context = await getBranchLandedDeleteContext(container, localBranch(), landedStatus(landed));
				assert.strictEqual(context, undefined, `${landed.via} at ${String(landed.tipSha)}`);
			}
		});
	});

	suite('getMergedPullRequestCleanupStatus', () => {
		const landedStatus = (via: 'pr' | 'git'): OverviewBranchMergeTarget =>
			({
				name: 'origin/main',
				landed: via === 'pr' ? { via: 'pr', tipSha: tip } : { via: 'git', confidence: 'high', tipSha: tip },
			}) as unknown as OverviewBranchMergeTarget;

		test('offers when the tip matches and the verdict is a pull request', async () => {
			const status = landedStatus('pr');
			const result = await getMergedPullRequestCleanupStatus(
				localBranch(),
				pullRequest('merged', tip),
				false,
				() => Promise.resolve(status),
			);
			assert.strictEqual(result, status);
		});

		test('stays quiet when the branch tip is past the pull request head', async () => {
			const getStatus = sinon.stub().resolves(landedStatus('pr'));
			const result = await getMergedPullRequestCleanupStatus(
				localBranch(),
				pullRequest('merged', 'bbb'),
				false,
				getStatus,
			);
			assert.strictEqual(result, undefined);
			assert.strictEqual(getStatus.called, false);
		});

		test('stays quiet without a local branch', async () => {
			const getStatus = sinon.stub().resolves(landedStatus('pr'));
			const result = await getMergedPullRequestCleanupStatus(
				undefined,
				pullRequest('merged', tip),
				false,
				getStatus,
			);
			assert.strictEqual(result, undefined);
			assert.strictEqual(getStatus.called, false);
		});

		test('stays quiet when the verdict is not a pull request', async () => {
			const result = await getMergedPullRequestCleanupStatus(
				localBranch(),
				pullRequest('merged', tip),
				false,
				() => Promise.resolve(landedStatus('git')),
			);
			assert.strictEqual(result, undefined);
		});

		test('stays quiet when suppressed', async () => {
			const getStatus = sinon.stub().resolves(landedStatus('pr'));
			const result = await getMergedPullRequestCleanupStatus(
				localBranch(),
				pullRequest('merged', tip),
				true,
				getStatus,
			);
			assert.strictEqual(result, undefined);
			assert.strictEqual(getStatus.called, false);
		});
	});

	suite('getMergedStackCleanupBranches', () => {
		const layer = (number: number, merged = true, headSha = `sha${number}`): PullRequestStackLayer => ({
			number: number,
			headRef: `l${number}`,
			headSha: headSha,
			merged: merged,
			draft: false,
		});
		const stackBranch = (number: number, overrides?: Record<string, unknown>): GitBranch =>
			({
				...localBranch(),
				id: `/repo|heads/l${number}`,
				name: `l${number}`,
				sha: `sha${number}`,
				...overrides,
			}) as unknown as GitBranch;
		const layers = [layer(1), layer(2), layer(3)];
		const byNumber =
			(overrides?: Record<number, GitBranch | undefined>) =>
			(l: PullRequestStackLayer): GitBranch | undefined =>
				l.number in (overrides ?? {}) ? overrides![l.number] : stackBranch(l.number);
		const never = () => Promise.resolve(false);

		test('offers every merged layer at its head, bottom to top', async () => {
			const result = await getMergedStackCleanupBranches(layers, 3, false, byNumber(), never);
			assert.deepStrictEqual(
				result.map(r => [r.pullRequestId, r.sha, r.branch.id]),
				[
					['1', 'sha1', '/repo|heads/l1'],
					['2', 'sha2', '/repo|heads/l2'],
					['3', 'sha3', '/repo|heads/l3'],
				],
			);
		});

		test('excludes a tip past the head without asking about checkout', async () => {
			const isCheckedOut = sinon.stub().resolves(false);
			const result = await getMergedStackCleanupBranches(
				layers,
				3,
				false,
				byNumber({ 2: stackBranch(2, { sha: 'moved' }) }),
				isCheckedOut,
			);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['1', '3'],
			);
			assert.strictEqual(
				isCheckedOut.getCalls().some(c => (c.args[0] as GitBranch).name === 'l2'),
				false,
			);
		});

		test('keeps merged lower layers when an upper layer is not merged', async () => {
			const result = await getMergedStackCleanupBranches(
				[layer(1), layer(2), layer(3, false)],
				2,
				false,
				byNumber(),
				never,
			);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['1', '2'],
			);
		});

		test('returns nothing when the acted layer is not merged', async () => {
			const result = await getMergedStackCleanupBranches(
				[layer(1), layer(2, false), layer(3)],
				2,
				false,
				byNumber(),
				never,
			);
			assert.deepStrictEqual(result, []);
		});

		test('excludes the current branch', async () => {
			const result = await getMergedStackCleanupBranches(
				layers,
				3,
				false,
				byNumber({ 3: stackBranch(3, { current: true }) }),
				never,
			);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['1', '2'],
			);
		});

		test('excludes a checked-out branch', async () => {
			const result = await getMergedStackCleanupBranches(layers, 3, false, byNumber(), b =>
				Promise.resolve(b.name === 'l1'),
			);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['2', '3'],
			);
		});

		test('skips a layer with no local branch', async () => {
			const result = await getMergedStackCleanupBranches(layers, 3, false, byNumber({ 2: undefined }), never);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['1', '3'],
			);
		});

		test('returns nothing when suppressed, without calling readers', async () => {
			const findBranch = sinon.stub().returns(stackBranch(1));
			const isCheckedOut = sinon.stub().resolves(false);
			const result = await getMergedStackCleanupBranches(layers, 3, true, findBranch, isCheckedOut);
			assert.deepStrictEqual(result, []);
			assert.strictEqual(findBranch.called, false);
			assert.strictEqual(isCheckedOut.called, false);
		});

		test('dedupes layers that resolve to the same branch', async () => {
			const shared = stackBranch(1, { sha: 'sha1' });
			const result = await getMergedStackCleanupBranches(
				[layer(1), layer(2, true, 'sha1'), layer(3)],
				3,
				false,
				l => (l.number === 3 ? stackBranch(3) : shared),
				never,
			);
			assert.deepStrictEqual(
				result.map(r => r.pullRequestId),
				['1', '3'],
			);
		});
	});

	suite('getPullRequestBranchLandedStatus', () => {
		const prStatus: OverviewBranchMergeTarget = {
			repoPath: '/repo',
			id: '/repo|remotes/origin/main',
			sha: 'mmm',
			name: 'origin/main',
			landed: {
				via: 'pr',
				confidence: 'highest',
				pullRequest: { id: '1', url: 'https://example.com/o/r/pull/1' },
				tipSha: tip,
			},
			targetBranch: 'origin/main',
			baseBranch: undefined,
			defaultBranch: undefined,
		};
		const gitStatus: OverviewBranchMergeTarget = {
			...prStatus,
			landed: { via: 'git', confidence: 'high', tipSha: tip },
		};

		test('reads the pull request verdict when the tip matches its head, without the default reader', async () => {
			const getDefaultStatus = sinon.stub().resolves(gitStatus);
			const result = await getPullRequestBranchLandedStatus(
				localBranch(),
				pullRequest('merged', tip),
				() => Promise.resolve(prStatus),
				getDefaultStatus,
			);
			assert.strictEqual(result, prStatus);
			assert.strictEqual(result?.landed?.via, 'pr');
			assert.strictEqual(getDefaultStatus.called, false);
		});

		test('reads the default verdict when the tip is past the pull request head', async () => {
			const getTipMatchedStatus = sinon.stub().resolves(prStatus);
			const result = await getPullRequestBranchLandedStatus(
				localBranch(),
				pullRequest('merged', 'bbb'),
				getTipMatchedStatus,
				() => Promise.resolve(gitStatus),
			);
			assert.strictEqual(result, gitStatus);
			assert.strictEqual(getTipMatchedStatus.called, false);
		});

		test('answers nothing for an open pull request at the tip', async () => {
			const getDefaultStatus = sinon.stub().resolves(gitStatus);
			const result = await getPullRequestBranchLandedStatus(
				localBranch(),
				pullRequest('opened', tip),
				() => Promise.resolve({ ...prStatus, landed: undefined }),
				getDefaultStatus,
			);
			assert.strictEqual(result, undefined);
			assert.strictEqual(getDefaultStatus.called, false);
		});

		test('reads the default verdict when the pull request has no head sha', async () => {
			const getTipMatchedStatus = sinon.stub().resolves(prStatus);
			const result = await getPullRequestBranchLandedStatus(
				localBranch(),
				pullRequest('merged'),
				getTipMatchedStatus,
				() => Promise.resolve(gitStatus),
			);
			assert.strictEqual(result, gitStatus);
			assert.strictEqual(getTipMatchedStatus.called, false);
		});
	});
});
