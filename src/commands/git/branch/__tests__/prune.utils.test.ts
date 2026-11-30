import * as assert from 'assert';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { OverviewBranchLanded, OverviewBranchMergeTarget } from '../../../../webviews/shared/overviewBranches.js';
import type { PruneEvidence } from '../prune.utils.js';
import {
	getPruneCandidateKind,
	isLandedPruneEvidence,
	pendingPruneEvidence,
	reducePruneEvidence,
	shouldPreselectForce,
} from '../prune.utils.js';

const tip = 'aaa';

function branch(overrides?: {
	current?: boolean;
	remote?: boolean;
	upstream?: { missing: boolean } | null;
}): GitBranch {
	const upstream = overrides?.upstream === undefined ? { missing: false } : overrides.upstream;
	return {
		repoPath: '/repo',
		id: '/repo|heads/feature',
		name: 'feature',
		sha: tip,
		current: overrides?.current ?? false,
		remote: overrides?.remote ?? false,
		detached: false,
		upstream:
			upstream != null
				? { name: 'origin/feature', missing: upstream.missing, state: { ahead: 0, behind: 0 } }
				: undefined,
	} as unknown as GitBranch;
}

function status(landed?: OverviewBranchLanded): OverviewBranchMergeTarget {
	return {
		repoPath: '/repo',
		id: '/repo|heads/main',
		sha: 'bbb',
		name: 'main',
		landed: landed,
		targetBranch: 'main',
		baseBranch: undefined,
		defaultBranch: 'main',
	};
}

function prLanded(tipSha: string | undefined): OverviewBranchLanded {
	return {
		via: 'pr',
		confidence: 'highest',
		pullRequest: { id: '17', url: 'https://example.com/o/r/pull/17' },
		tipSha: tipSha,
	};
}

function prEvidence(sha: string): PruneEvidence {
	return { state: 'landed-pr', description: 'pullRequestMerged', sha: sha, pullRequestId: '17' };
}

suite('commands/git/branch/prune.utils', () => {
	suite('getPruneCandidateKind', () => {
		test('excludes the current branch', () => {
			assert.strictEqual(
				getPruneCandidateKind(branch({ current: true, upstream: { missing: true } })),
				undefined,
			);
		});

		test('excludes a branch checked out in the default worktree', () => {
			assert.strictEqual(
				getPruneCandidateKind(branch({ upstream: { missing: true } }), { isDefault: true }),
				undefined,
			);
		});

		test('excludes a never-published branch', () => {
			assert.strictEqual(getPruneCandidateKind(branch({ upstream: null })), undefined);
		});

		test('excludes a remote branch', () => {
			assert.strictEqual(getPruneCandidateKind(branch({ remote: true, upstream: null })), undefined);
		});

		test('classifies a missing upstream as gone', () => {
			assert.strictEqual(getPruneCandidateKind(branch({ upstream: { missing: true } })), 'gone');
			assert.strictEqual(
				getPruneCandidateKind(branch({ upstream: { missing: true } }), { isDefault: false }),
				'gone',
			);
		});

		test('classifies a live upstream as kept', () => {
			assert.strictEqual(getPruneCandidateKind(branch({ upstream: { missing: false } })), 'kept');
		});
	});

	suite('reducePruneEvidence', () => {
		test('keeps a cachedOnly not-landed result pending', () => {
			const evidence = reducePruneEvidence(undefined, undefined, tip, 'cachedOnly');
			assert.strictEqual(evidence.state, 'pending');
			assert.strictEqual(isLandedPruneEvidence(evidence), false);

			assert.strictEqual(reducePruneEvidence(pendingPruneEvidence, status(), tip, 'cachedOnly').state, 'pending');
		});

		test('decides a default not-landed result as unknown', () => {
			const evidence = reducePruneEvidence(pendingPruneEvidence, undefined, tip, 'default');
			assert.deepStrictEqual(evidence, { state: 'unknown', description: 'notKnownMerged' });
			assert.strictEqual(isLandedPruneEvidence(evidence), false);

			assert.strictEqual(reducePruneEvidence(pendingPruneEvidence, status(), tip, 'default').state, 'unknown');
		});

		test('records pull request evidence at the tip', () => {
			for (const phase of ['cachedOnly', 'default'] as const) {
				const evidence = reducePruneEvidence(pendingPruneEvidence, status(prLanded(tip)), tip, phase);
				assert.deepStrictEqual(evidence, prEvidence(tip));
				assert.strictEqual(isLandedPruneEvidence(evidence), true);
			}
		});

		test('records git evidence at the tip, naming the target', () => {
			const commits = reducePruneEvidence(
				pendingPruneEvidence,
				status({ via: 'git', confidence: 'highest', tipSha: tip }),
				tip,
				'default',
			);
			assert.deepStrictEqual(commits, {
				state: 'landed-git',
				description: 'commitsInTarget',
				sha: tip,
				targetName: 'main',
			});
			assert.strictEqual(isLandedPruneEvidence(commits), true);

			const changes = reducePruneEvidence(
				pendingPruneEvidence,
				status({ via: 'git', confidence: 'medium', tipSha: tip }),
				tip,
				'default',
			);
			assert.strictEqual(changes.state, 'landed-git');
			assert.strictEqual(changes.description, 'changesInTarget');
		});

		test('leaves a cached result for another tip pending, so the default phase decides', () => {
			assert.strictEqual(
				reducePruneEvidence(pendingPruneEvidence, status(prLanded('old')), tip, 'cachedOnly').state,
				'pending',
			);
			assert.strictEqual(
				reducePruneEvidence(pendingPruneEvidence, status(prLanded(undefined)), tip, 'cachedOnly').state,
				'pending',
			);
		});

		test('decides a default result for another tip as unknown', () => {
			assert.strictEqual(
				reducePruneEvidence(pendingPruneEvidence, status(prLanded('old')), tip, 'default').state,
				'unknown',
			);
			assert.strictEqual(
				reducePruneEvidence(pendingPruneEvidence, status(prLanded(undefined)), tip, 'default').state,
				'unknown',
			);
		});
	});

	suite('shouldPreselectForce', () => {
		const shas = new Map([
			['a', 'sha-a'],
			['b', 'sha-b'],
		]);

		test('preselects when every selected branch has pull request evidence at its tip', () => {
			const evidence = new Map([
				['a', prEvidence('sha-a')],
				['b', prEvidence('sha-b')],
			]);
			assert.strictEqual(shouldPreselectForce(['a', 'b'], evidence, shas), true);
		});

		test('does not preselect a mixed selection', () => {
			const evidence = new Map<string, PruneEvidence>([
				['a', prEvidence('sha-a')],
				['b', { state: 'landed-git', description: 'commitsInTarget', sha: 'sha-b', targetName: 'main' }],
			]);
			assert.strictEqual(shouldPreselectForce(['a', 'b'], evidence, shas), false);

			evidence.set('b', pendingPruneEvidence);
			assert.strictEqual(shouldPreselectForce(['a', 'b'], evidence, shas), false);
		});

		test('does not preselect when a tip moved since the evidence', () => {
			const evidence = new Map([
				['a', prEvidence('sha-a')],
				['b', prEvidence('sha-b-old')],
			]);
			assert.strictEqual(shouldPreselectForce(['a', 'b'], evidence, shas), false);
		});

		test('does not preselect an empty selection', () => {
			assert.strictEqual(shouldPreselectForce([], new Map([['a', prEvidence('sha-a')]]), shas), false);
		});
	});
});
