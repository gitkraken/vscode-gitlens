import * as assert from 'assert';
import { ReferenceUpdateError, WorktreeDeleteError } from '../../errors.js';
import type { GitBranchReference } from '../../models/reference.js';
import type {
	BranchCleanupBranchEntry,
	BranchCleanupDeleteFacts,
	BranchCleanupDeleteItem,
	BranchCleanupDeleteRequest,
	BranchCleanupFacts,
	BranchCleanupOptions,
	BranchCleanupResult,
	BranchCleanupScan,
	BranchCleanupScanItem,
	BranchCleanupWorktreeEntry,
} from '../branchCleanup.utils.js';
import {
	classifyBranchForCleanup,
	classifyWorktreeForCleanup,
	compareBranchCleanupItems,
	createBranchCleanupFacts,
	createBranchCleanupScan,
	decideBranchCleanupDelete,
	getAgentActiveWorktreePaths,
	getBranchCleanupBranchDeleteFailure,
	getBranchCleanupItemSignature,
	getBranchCleanupMergedState,
	getBranchCleanupUpstreamState,
	getBranchCleanupWorktreeDeleteFailure,
	isBranchCleanupUpstreamProtected,
	isProtectedBranchName,
	isWorktreeAgentActive,
	resolveBranchCleanupDefaultTarget,
	resolveBranchCleanupDeleteRequest,
	selectBranchCleanupTarget,
	summarizeBranchCleanup,
	summarizeBranchCleanupDelete,
} from '../branchCleanup.utils.js';

const day = 24 * 60 * 60 * 1000;
const now = 1_700_000_000_000;
const options: BranchCleanupOptions = { now: now, staleThresholdDays: 90 };

function facts(overrides: Partial<BranchCleanupFacts> = {}): BranchCleanupFacts {
	return {
		name: 'feature/x',
		sha: 'abc123',
		current: false,
		isDefault: false,
		protected: false,
		upstream: { state: 'tracking' },
		merged: { kind: 'none' },
		ownCommits: 3,
		lastCommitDate: now - day,
		...overrides,
	};
}

function worktree(overrides: Partial<NonNullable<BranchCleanupFacts['worktree']>> = {}) {
	return {
		path: '/wt',
		opened: false,
		isDefault: false,
		hasWorkingChanges: false,
		prunable: false,
		locked: false,
		agentActive: false,
		...overrides,
	};
}

suite('Branch Cleanup Utils Test Suite', () => {
	suite('isBranchCleanupUpstreamProtected', () => {
		const remotes = ['origin', 'upstream'];

		test('protects an upstream whose remote-side name matches a protected pattern', () => {
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/develop', remotes, ['develop'], 'origin/main'),
				true,
			);
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/release/1.0', remotes, ['release/*'], 'origin/main'),
				true,
			);
		});

		test('protects the default branch on any remote', () => {
			assert.strictEqual(isBranchCleanupUpstreamProtected('upstream/main', remotes, [], 'origin/main'), true);
			assert.strictEqual(isBranchCleanupUpstreamProtected('upstream/main', remotes, [], 'main'), true);
		});

		test('does not protect other upstreams', () => {
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/feature', remotes, ['develop'], 'origin/main'),
				false,
			);
			assert.strictEqual(isBranchCleanupUpstreamProtected('origin/feature', remotes, [], undefined), false);
		});

		test('uses the real remote branch name when known', () => {
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/team/develop', remotes, ['develop'], 'origin/main', {
					remoteBranch: 'develop',
				}),
				true,
			);
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/team/develop', remotes, ['develop'], 'origin/main'),
				false,
			);
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('origin/team/main', remotes, [], 'origin/main', {
					remoteBranch: 'main',
				}),
				true,
			);
		});

		test('does not protect an upstream that is a local branch', () => {
			assert.strictEqual(
				isBranchCleanupUpstreamProtected('develop', remotes, ['develop'], 'origin/main', { local: true }),
				false,
			);
		});

		test('returns false for an unknown remote', () => {
			assert.strictEqual(isBranchCleanupUpstreamProtected('fork/main', remotes, ['main'], 'origin/main'), false);
		});
	});

	suite('isProtectedBranchName', () => {
		test('matches exact names, case-sensitively', () => {
			assert.strictEqual(isProtectedBranchName('main', ['main']), true);
			assert.strictEqual(isProtectedBranchName('Main', ['main']), false);
			assert.strictEqual(isProtectedBranchName('main2', ['main']), false);
			assert.strictEqual(isProtectedBranchName('main', []), false);
		});

		test('matches * globs', () => {
			assert.strictEqual(isProtectedBranchName('release/1.0', ['release/*']), true);
			assert.strictEqual(isProtectedBranchName('release/1.0/rc', ['release/*']), true);
			assert.strictEqual(isProtectedBranchName('release', ['release/*']), false);
			assert.strictEqual(isProtectedBranchName('hotfix/release/1', ['release/*']), false);
			assert.strictEqual(isProtectedBranchName('v1-final', ['v*-final']), true);
		});

		test('treats regex metacharacters literally', () => {
			assert.strictEqual(isProtectedBranchName('feat.x+1', ['feat.x+1']), true);
			assert.strictEqual(isProtectedBranchName('featAx+1', ['feat.x+1']), false);
			assert.strictEqual(isProtectedBranchName('feat.x+1', ['feat.x+1*']), true);
			assert.strictEqual(isProtectedBranchName('featAxx1', ['feat.x+1*']), false);
			assert.strictEqual(isProtectedBranchName('a(b)', ['a(b)*']), true);
		});

		test('matches any pattern and ignores empty ones', () => {
			assert.strictEqual(isProtectedBranchName('develop', ['main', '', 'develop']), true);
			assert.strictEqual(isProtectedBranchName('', ['']), false);
		});
	});

	suite('classifyBranchForCleanup', () => {
		const neverCases: [string, Partial<BranchCleanupFacts>, string[]][] = [
			['current', { current: true }, ['current']],
			['default', { isDefault: true }, ['default']],
			['protected', { protected: true }, ['protected']],
			['worktree opened', { worktree: worktree({ opened: true }) }, ['worktreeOpened']],
			['worktree default', { worktree: worktree({ isDefault: true }) }, ['worktreeDefault']],
		];
		for (const [title, overrides, reasons] of neverCases) {
			test(`never: ${title}`, () => {
				const result = classifyBranchForCleanup(
					facts({ ...overrides, merged: { kind: 'merged', into: 'main' } }),
					options,
				);
				assert.deepStrictEqual(result, { kind: 'never', reasons: reasons });
			});
		}

		test('never lists all applicable never reasons only', () => {
			const result = classifyBranchForCleanup(
				facts({
					current: true,
					isDefault: true,
					protected: true,
					merged: { kind: 'merged' },
					worktree: worktree({ opened: true, isDefault: true, hasWorkingChanges: true, agentActive: true }),
				}),
				options,
			);
			assert.deepStrictEqual(result, {
				kind: 'never',
				reasons: ['current', 'default', 'protected', 'worktreeOpened', 'worktreeDefault'],
			});
		});

		const safeCases: [string, Partial<BranchCleanupFacts>, string[]][] = [
			['merged', { merged: { kind: 'merged', into: 'main' } }, ['merged']],
			['rebased', { merged: { kind: 'rebased', into: 'main' } }, ['rebaseMerged']],
			[
				'upstream gone, no own commits',
				{ upstream: { state: 'gone' }, ownCommits: 0 },
				['upstreamGoneNoOwnCommits'],
			],
			[
				'merged and upstream gone with no own commits',
				{ merged: { kind: 'merged' }, upstream: { state: 'gone' }, ownCommits: 0 },
				['merged', 'upstreamGoneNoOwnCommits'],
			],
			['merged with clean worktree', { merged: { kind: 'merged' }, worktree: worktree() }, ['merged']],
			['stale but merged', { merged: { kind: 'merged' }, lastCommitDate: now - 1000 * day }, ['merged']],
			[
				'merged with upstream gone and own commits',
				{ merged: { kind: 'merged' }, upstream: { state: 'gone' }, ownCommits: 5 },
				['merged'],
			],
		];
		for (const [title, overrides, reasons] of safeCases) {
			test(`safe: ${title}`, () => {
				assert.deepStrictEqual(classifyBranchForCleanup(facts(overrides), options), {
					kind: 'safe',
					reasons: reasons,
				});
			});
		}

		const reviewCases: [string, Partial<BranchCleanupFacts>, string[]][] = [
			[
				'stale with agent active',
				{ lastCommitDate: now - 91 * day, worktree: worktree({ agentActive: true }) },
				['worktreeAgentActive', 'stale'],
			],
			[
				'stale with changes',
				{ lastCommitDate: now - 91 * day, worktree: worktree({ hasWorkingChanges: true }) },
				['worktreeHasChanges', 'stale'],
			],
			[
				'stale with changes unknown',
				{ lastCommitDate: now - 91 * day, worktree: worktree({ hasWorkingChanges: undefined }) },
				['worktreeChangesUnknown', 'stale'],
			],
			[
				'stale with locked worktree',
				{ lastCommitDate: now - 91 * day, worktree: worktree({ locked: true }) },
				['worktreeLocked', 'stale'],
			],
			[
				'upstream gone with own commits',
				{ upstream: { state: 'gone' }, ownCommits: 2 },
				['upstreamGoneWithOwnCommits'],
			],
			[
				'upstream gone with unknown own commits',
				{ upstream: { state: 'gone' }, ownCommits: undefined },
				['upstreamGoneWithOwnCommits'],
			],
			[
				'upstream gone with unknown merge state and own commits',
				{ upstream: { state: 'gone' }, merged: { kind: 'unknown' }, ownCommits: 1 },
				['upstreamGoneWithOwnCommits'],
			],
			['stale', { lastCommitDate: now - 91 * day }, ['stale']],
			[
				'possibly squash merged',
				{ merged: { kind: 'possiblySquashed', into: 'main' } },
				['possiblySquashMerged'],
			],
			[
				'possibly squash merged with upstream gone',
				{ merged: { kind: 'possiblySquashed', into: 'main' }, upstream: { state: 'gone' }, ownCommits: 2 },
				['possiblySquashMerged', 'upstreamGoneWithOwnCommits'],
			],
		];
		for (const [title, overrides, reasons] of reviewCases) {
			test(`review: ${title}`, () => {
				assert.deepStrictEqual(classifyBranchForCleanup(facts(overrides), options), {
					kind: 'review',
					reasons: reasons,
				});
			});
		}

		test('review lists every review reason followed by holding safe reasons', () => {
			const result = classifyBranchForCleanup(
				facts({
					merged: { kind: 'rebased' },
					upstream: { state: 'gone' },
					ownCommits: 0,
					worktree: worktree({ agentActive: true, hasWorkingChanges: true, locked: true }),
				}),
				options,
			);
			assert.deepStrictEqual(result, {
				kind: 'review',
				reasons: [
					'worktreeAgentActive',
					'worktreeHasChanges',
					'worktreeLocked',
					'rebaseMerged',
					'upstreamGoneNoOwnCommits',
				],
			});
		});

		test('review combines unmerged reasons', () => {
			const result = classifyBranchForCleanup(
				facts({
					upstream: { state: 'gone' },
					ownCommits: 4,
					lastCommitDate: now - 200 * day,
					worktree: worktree({ locked: true }),
				}),
				options,
			);
			assert.deepStrictEqual(result, {
				kind: 'review',
				reasons: ['worktreeLocked', 'upstreamGoneWithOwnCommits', 'stale'],
			});
		});

		test('precedence: never beats review and safe', () => {
			const result = classifyBranchForCleanup(
				facts({ current: true, merged: { kind: 'merged' }, worktree: worktree({ locked: true }) }),
				options,
			);
			assert.strictEqual(result?.kind, 'never');
		});

		test('precedence: review beats safe', () => {
			const result = classifyBranchForCleanup(
				facts({ merged: { kind: 'merged' }, worktree: worktree({ hasWorkingChanges: true }) }),
				options,
			);
			assert.deepStrictEqual(result, { kind: 'review', reasons: ['worktreeHasChanges', 'merged'] });
		});

		test('not a candidate: active unmerged branch', () => {
			assert.strictEqual(classifyBranchForCleanup(facts(), options), undefined);
			assert.strictEqual(classifyBranchForCleanup(facts({ upstream: { state: 'none' } }), options), undefined);
		});

		suite('worktree state alone does not make a candidate', () => {
			const cases: [string, Partial<NonNullable<BranchCleanupFacts['worktree']>>][] = [
				['uncommitted changes', { hasWorkingChanges: true }],
				['agent active', { agentActive: true }],
				['locked', { locked: true }],
				['changes unknown', { hasWorkingChanges: undefined }],
			];
			for (const [title, overrides] of cases) {
				test(`fresh unmerged branch with ${title} is not a candidate`, () => {
					assert.strictEqual(
						classifyBranchForCleanup(facts({ worktree: worktree(overrides) }), options),
						undefined,
					);
				});
			}

			test('fresh unmerged branch with every worktree reason is not a candidate', () => {
				assert.strictEqual(
					classifyBranchForCleanup(
						facts({ worktree: worktree({ hasWorkingChanges: true, agentActive: true, locked: true }) }),
						options,
					),
					undefined,
				);
			});
		});

		test('unknown merge state never yields safe', () => {
			assert.strictEqual(classifyBranchForCleanup(facts({ merged: { kind: 'unknown' } }), options), undefined);
			assert.deepStrictEqual(
				classifyBranchForCleanup(
					facts({ merged: { kind: 'unknown' }, lastCommitDate: now - 365 * day }),
					options,
				),
				{ kind: 'review', reasons: ['stale'] },
			);
		});

		suite('a branch at its merge target tip', () => {
			const atTip = {
				sha: 'tip',
				mergeTargetSha: 'tip',
				merged: { kind: 'merged', into: 'main' },
				ownCommits: 0,
			} as const;

			test('is not offered when it has no upstream', () => {
				assert.strictEqual(
					classifyBranchForCleanup(facts({ ...atTip, upstream: { state: 'none' } }), options),
					undefined,
				);
			});

			test('is not offered while its upstream is tracked', () => {
				assert.strictEqual(classifyBranchForCleanup(facts({ ...atTip }), options), undefined);
			});

			test('is safe once its upstream is gone', () => {
				assert.deepStrictEqual(
					classifyBranchForCleanup(facts({ ...atTip, upstream: { state: 'gone' } }), options),
					{
						kind: 'safe',
						reasons: ['merged', 'upstreamGoneNoOwnCommits'],
					},
				);
			});

			test('is only reviewed for staleness', () => {
				assert.deepStrictEqual(
					classifyBranchForCleanup(
						facts({ ...atTip, upstream: { state: 'none' }, lastCommitDate: now - 91 * day }),
						options,
					),
					{ kind: 'review', reasons: ['stale'] },
				);
			});

			test('stays safe when its target has moved on', () => {
				assert.deepStrictEqual(
					classifyBranchForCleanup(
						facts({ ...atTip, mergeTargetSha: 'newer', upstream: { state: 'none' } }),
						options,
					),
					{ kind: 'safe', reasons: ['merged'] },
				);
			});

			test('does not hold back rebase evidence', () => {
				assert.deepStrictEqual(
					classifyBranchForCleanup(facts({ ...atTip, merged: { kind: 'rebased', into: 'main' } }), options),
					{ kind: 'safe', reasons: ['rebaseMerged'] },
				);
			});
		});

		test('unknown ownCommits never yields upstreamGoneNoOwnCommits', () => {
			const result = classifyBranchForCleanup(
				facts({ upstream: { state: 'gone' }, ownCommits: undefined }),
				options,
			);
			assert.strictEqual(result?.kind, 'review');
		});

		test('unknown lastCommitDate is not stale', () => {
			assert.strictEqual(classifyBranchForCleanup(facts({ lastCommitDate: undefined }), options), undefined);
		});

		test('stale boundary: exactly at threshold is not stale, just over is stale', () => {
			assert.strictEqual(classifyBranchForCleanup(facts({ lastCommitDate: now - 90 * day }), options), undefined);
			assert.deepStrictEqual(classifyBranchForCleanup(facts({ lastCommitDate: now - 90 * day - 1 }), options), {
				kind: 'review',
				reasons: ['stale'],
			});
		});

		test('tracking and none upstreams never produce upstream-gone reasons', () => {
			for (const state of ['none', 'tracking'] as const) {
				assert.strictEqual(
					classifyBranchForCleanup(facts({ upstream: { state: state }, ownCommits: 0 }), options),
					undefined,
				);
			}
		});
	});

	test('a missing worktree folder does not add an unknown-changes reason', () => {
		assert.deepStrictEqual(
			classifyBranchForCleanup(
				facts({
					merged: { kind: 'merged', into: 'main' },
					worktree: worktree({ prunable: true, locked: true, hasWorkingChanges: undefined }),
				}),
				options,
			),
			{ kind: 'review', reasons: ['worktreeLocked', 'merged'] },
		);
	});

	suite('classifyWorktreeForCleanup', () => {
		const base = {
			path: '/wt',
			prunable: true,
			locked: false,
			opened: false,
			isDefault: false,
			hasBranch: false,
			reachable: true,
		};

		test('prunable orphan whose commit a ref holds is safe', () => {
			assert.deepStrictEqual(classifyWorktreeForCleanup(base), { kind: 'safe', reasons: ['worktreePrunable'] });
		});

		test('prunable orphan with a branch is safe without a reachability answer', () => {
			assert.deepStrictEqual(classifyWorktreeForCleanup({ ...base, hasBranch: true, reachable: undefined }), {
				kind: 'safe',
				reasons: ['worktreePrunable'],
			});
		});

		test('detached prunable orphan whose commit no ref holds, or that could not be checked, needs review', () => {
			for (const reachable of [false, undefined]) {
				assert.deepStrictEqual(classifyWorktreeForCleanup({ ...base, reachable: reachable }), {
					kind: 'review',
					reasons: ['worktreeDetachedUnreachable', 'worktreePrunable'],
				});
			}
		});

		test('locked prunable orphan needs review instead of being safe', () => {
			assert.deepStrictEqual(classifyWorktreeForCleanup({ ...base, locked: true }), {
				kind: 'review',
				reasons: ['worktreeLocked', 'worktreePrunable'],
			});
			assert.deepStrictEqual(classifyWorktreeForCleanup({ ...base, locked: true, hasBranch: true }), {
				kind: 'review',
				reasons: ['worktreeLocked', 'worktreePrunable'],
			});
		});

		test('locked detached prunable orphan whose commit no ref holds keeps the unreachable reason', () => {
			assert.deepStrictEqual(classifyWorktreeForCleanup({ ...base, locked: true, reachable: false }), {
				kind: 'review',
				reasons: ['worktreeLocked', 'worktreeDetachedUnreachable', 'worktreePrunable'],
			});
		});

		test('a locked worktree that is not otherwise a candidate is still not a candidate', () => {
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, locked: true, prunable: false }), undefined);
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, locked: true, opened: true }), undefined);
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, locked: true, isDefault: true }), undefined);
		});

		test('not prunable, opened, or default is not a candidate', () => {
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, prunable: false }), undefined);
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, opened: true }), undefined);
			assert.strictEqual(classifyWorktreeForCleanup({ ...base, isDefault: true }), undefined);
		});
	});

	suite('summarizeBranchCleanup', () => {
		test('counts safe and review, ignoring never and undefined', () => {
			const results: (BranchCleanupResult | undefined)[] = [
				{ kind: 'safe', reasons: ['merged'] },
				{ kind: 'safe', reasons: ['rebaseMerged'] },
				{ kind: 'review', reasons: ['stale'] },
				{ kind: 'never', reasons: ['current'] },
				undefined,
			];
			assert.deepStrictEqual(summarizeBranchCleanup(results), { safe: 2, review: 1 });
		});

		test('handles empty input', () => {
			assert.deepStrictEqual(summarizeBranchCleanup([]), { safe: 0, review: 0 });
		});
	});

	suite('compareBranchCleanupItems', () => {
		test('orders safe before review, oldest first, then by name', () => {
			const items = [
				{ name: 'e', lastCommitDate: undefined, kind: 'safe' as const },
				{ name: 'd', lastCommitDate: 1, kind: 'review' as const },
				{ name: 'c', lastCommitDate: 20, kind: 'safe' as const },
				{ name: 'b', lastCommitDate: 10, kind: 'safe' as const },
				{ name: 'a', lastCommitDate: 10, kind: 'safe' as const },
			];
			items.sort(compareBranchCleanupItems);
			assert.deepStrictEqual(
				items.map(i => i.name),
				['a', 'b', 'c', 'e', 'd'],
			);
		});
	});
	suite('getBranchCleanupUpstreamState', () => {
		test('maps no upstream, a tracked upstream and a gone upstream', () => {
			assert.strictEqual(getBranchCleanupUpstreamState(undefined), 'none');
			assert.strictEqual(getBranchCleanupUpstreamState({ missing: false }), 'tracking');
			assert.strictEqual(getBranchCleanupUpstreamState({ missing: true }), 'gone');
		});
	});

	suite('getBranchCleanupMergedState', () => {
		const localMain: GitBranchReference = {
			refType: 'branch',
			name: 'main',
			ref: 'main',
			remote: false,
			repoPath: '/repo',
		};

		test('an unanswered check is unknown', () => {
			assert.deepStrictEqual(getBranchCleanupMergedState(undefined, 'origin/main'), { kind: 'unknown' });
		});

		test('not merged is none', () => {
			assert.deepStrictEqual(getBranchCleanupMergedState({ merged: false }, 'origin/main'), { kind: 'none' });
		});

		test('ancestry is merged into the target', () => {
			assert.deepStrictEqual(
				getBranchCleanupMergedState({ merged: true, confidence: 'highest' }, 'origin/main'),
				{ kind: 'merged', into: 'origin/main' },
			);
		});

		test('patch equivalence is rebased', () => {
			assert.deepStrictEqual(getBranchCleanupMergedState({ merged: true, confidence: 'high' }, 'origin/main'), {
				kind: 'rebased',
				into: 'origin/main',
			});
		});

		test('a medium-confidence squash detection is only a possible squash merge', () => {
			assert.deepStrictEqual(getBranchCleanupMergedState({ merged: true, confidence: 'medium' }, 'origin/main'), {
				kind: 'possiblySquashed',
				into: 'origin/main',
			});
		});

		test('a possible squash merge is offered for review, never as safe', () => {
			assert.deepStrictEqual(
				classifyBranchForCleanup(
					facts({
						merged: getBranchCleanupMergedState({ merged: true, confidence: 'medium' }, 'main'),
						upstream: { state: 'none' },
						ownCommits: 0,
					}),
					options,
				),
				{ kind: 'review', reasons: ['possiblySquashMerged'] },
			);
		});

		test('names the local branch when only it holds the merge', () => {
			assert.deepStrictEqual(
				getBranchCleanupMergedState(
					{ merged: true, confidence: 'highest', localBranchOnly: localMain },
					'origin/main',
				),
				{ kind: 'merged', into: 'main' },
			);
		});
	});

	suite('resolveBranchCleanupDefaultTarget', () => {
		const remotes = ['origin', 'upstream'];

		test("prefers the remote's default branch", () => {
			const names = new Set(['main', 'origin/main']);
			assert.strictEqual(
				resolveBranchCleanupDefaultTarget('origin/main', n => names.has(n), remotes),
				'origin/main',
			);
		});

		test('falls back to the local copy when the remote branch is missing', () => {
			const names = new Set(['trunk']);
			assert.strictEqual(
				resolveBranchCleanupDefaultTarget('origin/trunk', n => names.has(n), remotes),
				'trunk',
			);
		});

		test('falls back to well-known names when no default is known', () => {
			assert.strictEqual(
				resolveBranchCleanupDefaultTarget(undefined, n => n === 'origin/master', remotes),
				'origin/master',
			);
			assert.strictEqual(
				resolveBranchCleanupDefaultTarget(undefined, n => n === 'main', remotes),
				'main',
			);
			assert.strictEqual(
				resolveBranchCleanupDefaultTarget(undefined, () => false, remotes),
				undefined,
			);
		});
	});

	suite('selectBranchCleanupTarget', () => {
		const names = new Set(['main', 'origin/main', 'develop', 'origin/feature', 'upstream/feature']);
		const hasBranch = (name: string) => names.has(name);
		const remotes = ['origin', 'upstream'];
		const branch = { name: 'feature', upstream: { name: 'origin/feature' } };

		test('compares a branch with its upstream only when that upstream is the default target', () => {
			const fromMain = { name: 'feature', upstream: { name: 'origin/main' } };
			assert.strictEqual(
				selectBranchCleanupTarget(fromMain, ['origin/main'], hasBranch, remotes, 'origin/main'),
				'origin/main',
			);
			assert.strictEqual(selectBranchCleanupTarget(fromMain, ['origin/main'], hasBranch, remotes), undefined);
		});

		test('takes the first existing candidate', () => {
			assert.strictEqual(
				selectBranchCleanupTarget(branch, [undefined, 'missing', 'develop', 'origin/main'], hasBranch, remotes),
				'develop',
			);
		});

		test('skips the branch itself, its upstream and its copies on other remotes', () => {
			assert.strictEqual(
				selectBranchCleanupTarget(
					branch,
					['feature', 'origin/feature', 'upstream/feature', 'origin/main'],
					hasBranch,
					remotes,
				),
				'origin/main',
			);
		});

		test('answers nothing when no candidate is usable', () => {
			assert.strictEqual(
				selectBranchCleanupTarget(
					{ name: 'main', upstream: { name: 'origin/main' } },
					['origin/main'],
					hasBranch,
					remotes,
				),
				undefined,
			);
		});
	});

	suite('agent sessions', () => {
		const sessions = [
			{ worktreePath: '/repo/wt-b', phase: 'working' },
			{ worktreePath: '/repo/wt-a', phase: 'idle' },
			{ worktreePath: '/repo/wt-c', phase: 'ended' },
			{ worktreePath: '/repo/wt-a', phase: 'waiting' },
			{ phase: 'working' },
		];

		test('collects the worktrees of sessions that have not ended', () => {
			assert.deepStrictEqual(getAgentActiveWorktreePaths(sessions), ['/repo/wt-a', '/repo/wt-b']);
		});

		test('matches a worktree path against the active ones', () => {
			const paths = getAgentActiveWorktreePaths(sessions);
			assert.strictEqual(isWorktreeAgentActive('/repo/wt-a', paths), true);
			assert.strictEqual(isWorktreeAgentActive('/repo/wt-a/', paths), true);
			assert.strictEqual(isWorktreeAgentActive('/repo/wt-c', paths), false);
			assert.strictEqual(isWorktreeAgentActive('/repo', paths), false);
		});
	});

	suite('createBranchCleanupFacts', () => {
		test('maps a branch and its context', () => {
			const date = new Date(now - 2 * day);
			assert.deepStrictEqual(
				createBranchCleanupFacts(
					{ name: 'release/1.0', sha: 'abc', current: false, date: date, upstream: { missing: true } },
					{
						isDefault: false,
						protectedPatterns: ['release/*'],
						merged: { kind: 'merged', into: 'origin/main' },
						mergeTargetSha: 'def',
						ownCommits: 0,
						worktree: undefined,
					},
				),
				{
					name: 'release/1.0',
					sha: 'abc',
					current: false,
					isDefault: false,
					protected: true,
					upstream: { state: 'gone' },
					merged: { kind: 'merged', into: 'origin/main' },
					mergeTargetSha: 'def',
					ownCommits: 0,
					lastCommitDate: date.getTime(),
					worktree: undefined,
				},
			);
		});

		test('leaves an unknown sha and date empty', () => {
			const result = createBranchCleanupFacts(
				{ name: 'x', current: true, date: undefined },
				{
					isDefault: false,
					protectedPatterns: [],
					merged: { kind: 'unknown' },
					mergeTargetSha: undefined,
					ownCommits: undefined,
					worktree: undefined,
				},
			);
			assert.strictEqual(result.sha, '');
			assert.strictEqual(result.lastCommitDate, undefined);
			assert.deepStrictEqual(result.upstream, { state: 'none' });
		});
	});

	suite('createBranchCleanupScan', () => {
		function entry(overrides: Partial<BranchCleanupFacts>, upstreamName?: string): BranchCleanupBranchEntry {
			return {
				facts: facts(overrides),
				upstreamName: upstreamName,
				upstreamSha: upstreamName != null ? `${upstreamName}-sha` : undefined,
			};
		}

		function worktreeEntry(overrides: Partial<BranchCleanupWorktreeEntry> = {}): BranchCleanupWorktreeEntry {
			return {
				path: '/orphan',
				prunable: true,
				locked: false,
				opened: false,
				isDefault: false,
				hasBranch: false,
				reachable: true,
				name: 'orphan',
				sha: 'def',
				hasWorkingChanges: false,
				agentActive: false,
				...overrides,
			};
		}

		test('copies remote, remote branch and local upstream details', () => {
			const scan = createBranchCleanupScan(
				'/repo',
				[
					{
						...entry(
							{ name: 'a', merged: { kind: 'merged', into: 'main' }, ownCommits: 0 },
							'origin/team/a',
						),
						upstreamRemote: 'origin',
						upstreamRemoteBranch: 'a',
					},
					{
						...entry({ name: 'b', merged: { kind: 'merged', into: 'main' }, ownCommits: 0 }, 'main'),
						upstreamLocal: true,
					},
				],
				[],
				options,
			);

			assert.deepStrictEqual(scan.items[0].upstream, {
				name: 'origin/team/a',
				state: 'tracking',
				sha: 'origin/team/a-sha',
				remote: 'origin',
				remoteBranch: 'a',
			});
			assert.deepStrictEqual(scan.items[1].upstream, {
				name: 'main',
				state: 'tracking',
				sha: 'main-sha',
				local: true,
			});
		});

		test('keeps safe and review candidates, sorted, and counts them', () => {
			const scan = createBranchCleanupScan(
				'/repo',
				[
					entry({ name: 'active' }),
					entry({ name: 'current', current: true, merged: { kind: 'merged', into: 'main' } }),
					entry(
						{ name: 'old', lastCommitDate: now - 100 * day, upstream: { state: 'gone' }, ownCommits: 2 },
						'origin/old',
					),
					entry({ name: 'done', merged: { kind: 'merged', into: 'main' }, ownCommits: 0 }, 'origin/done'),
				],
				[],
				options,
			);

			assert.strictEqual(scan.repoPath, '/repo');
			assert.strictEqual(scan.scannedAt, now);
			assert.deepStrictEqual(
				scan.items.map(i => [i.name, i.kind]),
				[
					['done', 'safe'],
					['old', 'review'],
				],
			);
			assert.deepStrictEqual(scan.summary, { safe: 1, review: 1 });

			const [done, old] = scan.items;
			assert.strictEqual(done.type, 'branch');
			assert.strictEqual(done.mergedInto, 'main');
			assert.deepStrictEqual(done.upstream, { name: 'origin/done', state: 'tracking', sha: 'origin/done-sha' });
			assert.deepStrictEqual(old.reasons, ['upstreamGoneWithOwnCommits', 'stale']);
			assert.deepStrictEqual(old.upstream, { name: 'origin/old', state: 'gone', sha: 'origin/old-sha' });
		});

		test('flags a protected upstream on the scan item', () => {
			const scan = createBranchCleanupScan(
				'/repo',
				[
					{
						...entry(
							{ name: 'dev', merged: { kind: 'merged', into: 'main' }, ownCommits: 0 },
							'origin/develop',
						),
						upstreamProtected: true,
					},
				],
				[],
				options,
			);

			assert.deepStrictEqual(scan.items[0].upstream, {
				name: 'origin/develop',
				state: 'tracking',
				sha: 'origin/develop-sha',
				protected: true,
			});
		});

		test('adds prunable worktrees that no branch item covers', () => {
			const scan = createBranchCleanupScan(
				'/repo',
				[
					entry({
						name: 'feature',
						merged: { kind: 'merged', into: 'main' },
						worktree: worktree({ path: '/wt-feature', prunable: true }),
					}),
				],
				[
					worktreeEntry({ path: '/wt-feature', hasBranch: true, name: 'feature' }),
					worktreeEntry(),
					worktreeEntry({ path: '/open', name: 'open', opened: true }),
					worktreeEntry({ path: '/present', name: 'present', prunable: false }),
				],
				options,
			);

			assert.deepStrictEqual(
				scan.items.map(i => [i.type, i.name]),
				[
					['branch', 'feature'],
					['worktree', 'orphan'],
				],
			);
			assert.deepStrictEqual(scan.items[1].reasons, ['worktreePrunable']);
			assert.deepStrictEqual(scan.items[1].worktree, {
				path: '/orphan',
				hasWorkingChanges: false,
				agentActive: false,
				prunable: true,
			});
			assert.strictEqual(scan.items[0].worktree?.prunable, true);
			assert.deepStrictEqual(scan.summary, { safe: 2, review: 0 });
		});

		test('offers a locked prunable orphan for review, not as safe', () => {
			const scan = createBranchCleanupScan('/repo', [], [worktreeEntry({ locked: true })], options);

			assert.strictEqual(scan.items[0].kind, 'review');
			assert.deepStrictEqual(scan.items[0].reasons, ['worktreeLocked', 'worktreePrunable']);
			assert.deepStrictEqual(scan.summary, { safe: 0, review: 1 });
		});

		test('offers a detached orphan whose commit no ref holds for review only', () => {
			const scan = createBranchCleanupScan(
				'/repo',
				[],
				[worktreeEntry({ path: '/lost', name: 'lost', reachable: false }), worktreeEntry()],
				options,
			);

			assert.deepStrictEqual(
				scan.items.map(i => [i.name, i.kind, i.reasons]),
				[
					['orphan', 'safe', ['worktreePrunable']],
					['lost', 'review', ['worktreeDetachedUnreachable', 'worktreePrunable']],
				],
			);
			assert.deepStrictEqual(scan.summary, { safe: 1, review: 1 });
		});
	});

	suite('resolveBranchCleanupDeleteRequest', () => {
		function scanItem(overrides: Partial<BranchCleanupScanItem> = {}): BranchCleanupScanItem {
			return { type: 'branch', name: 'feature', sha: 'abc', kind: 'safe', reasons: ['merged'], ...overrides };
		}

		const plain = scanItem();
		const withWorktree = scanItem({
			name: 'wt-branch',
			sha: 'def',
			worktree: { path: '/wt', hasWorkingChanges: false, agentActive: false },
		});
		const scan: BranchCleanupScan = {
			repoPath: '/repo',
			scannedAt: now,
			items: [plain, withWorktree],
			summary: { safe: 2, review: 0 },
		};
		const plainSignature = getBranchCleanupItemSignature(plain);
		const worktreeSignature = getBranchCleanupItemSignature(withWorktree);

		function request(items: BranchCleanupDeleteRequest['items'], scannedAt = now): BranchCleanupDeleteRequest {
			return { scannedAt: scannedAt, items: items, deleteRemotes: false };
		}

		test('pairs requested items with the scanned items they name', () => {
			const entries = resolveBranchCleanupDeleteRequest(
				scan,
				request([
					{ type: 'branch', name: 'feature', sha: 'abc', signature: plainSignature },
					{
						type: 'branch',
						name: 'wt-branch',
						sha: 'def',
						worktreePath: '/wt',
						signature: worktreeSignature,
					},
				]),
			);

			assert.deepStrictEqual(
				entries.map(e => [e.item.name, e.item.status, e.scanned]),
				[
					['feature', 'pending', plain],
					['wt-branch', 'pending', withWorktree],
				],
			);
		});

		test('skips an item whose sha, type, or worktree differs from the scan as notScanned', () => {
			const entries = resolveBranchCleanupDeleteRequest(
				scan,
				request([
					{ type: 'branch', name: 'feature', sha: 'moved', signature: plainSignature },
					{ type: 'worktree', name: 'feature', sha: 'abc', signature: plainSignature },
					{ type: 'branch', name: 'wt-branch', sha: 'def', signature: worktreeSignature },
					{
						type: 'branch',
						name: 'wt-branch',
						sha: 'def',
						worktreePath: '/elsewhere',
						signature: worktreeSignature,
					},
					{ type: 'branch', name: 'unknown', sha: 'abc', signature: plainSignature },
				]),
			);

			assert.strictEqual(entries.length, 5);
			for (const entry of entries) {
				assert.strictEqual(entry.scanned, undefined);
				assert.strictEqual(entry.item.status, 'skipped');
				assert.strictEqual(entry.item.reason, 'notScanned');
			}
		});

		test('skips an item whose consequences in the scan differ from the ones the user confirmed as changed', () => {
			const confirmedClean = getBranchCleanupItemSignature(withWorktree);
			const nowDirty = scanItem({
				name: 'wt-branch',
				sha: 'def',
				kind: 'review',
				reasons: ['worktreeHasChanges', 'merged'],
				worktree: { path: '/wt', hasWorkingChanges: true, agentActive: false },
			});
			const confirmedTracking = getBranchCleanupItemSignature(
				scanItem({ upstream: { name: 'origin/feature', state: 'tracking', sha: 'remote-1' } }),
			);
			const remoteMoved = scanItem({ upstream: { name: 'origin/feature', state: 'tracking', sha: 'remote-2' } });
			const rescanned: BranchCleanupScan = { ...scan, items: [remoteMoved, nowDirty] };

			const entries = resolveBranchCleanupDeleteRequest(
				rescanned,
				request([
					{ type: 'branch', name: 'feature', sha: 'abc', signature: confirmedTracking },
					{ type: 'branch', name: 'wt-branch', sha: 'def', worktreePath: '/wt', signature: confirmedClean },
				]),
			);

			assert.deepStrictEqual(
				entries.map(e => [e.item.name, e.item.status, e.item.reason, e.scanned]),
				[
					['feature', 'skipped', 'changed', undefined],
					['wt-branch', 'skipped', 'changed', undefined],
				],
			);
		});

		test('skips everything when the request was built from a different scan, or there is none', () => {
			const items = [{ type: 'branch' as const, name: 'feature', sha: 'abc', signature: plainSignature }];

			for (const entries of [
				resolveBranchCleanupDeleteRequest(scan, request(items, now - 1)),
				resolveBranchCleanupDeleteRequest(undefined, request(items)),
			]) {
				assert.deepStrictEqual(
					entries.map(e => [e.item.status, e.item.reason, e.scanned]),
					[['skipped', 'notScanned', undefined]],
				);
			}
		});

		test('acts on a repeated item only once', () => {
			const entries = resolveBranchCleanupDeleteRequest(
				scan,
				request([
					{ type: 'branch', name: 'feature', sha: 'abc', signature: plainSignature },
					{ type: 'branch', name: 'feature', sha: 'abc', signature: plainSignature },
				]),
			);

			assert.strictEqual(entries.length, 1);
		});

		test('carries only the identity of a requested item, never other fields', () => {
			const forged = {
				type: 'branch',
				name: 'feature',
				sha: 'abc',
				signature: plainSignature,
				status: 'deleted',
				force: true,
			} as const;
			const [entry] = resolveBranchCleanupDeleteRequest(scan, request([forged]));

			assert.deepStrictEqual(entry.item, {
				type: 'branch',
				name: 'feature',
				sha: 'abc',
				worktreePath: undefined,
				status: 'pending',
			});
		});
	});

	suite('getBranchCleanupItemSignature', () => {
		const base: BranchCleanupScanItem = {
			type: 'branch',
			name: 'feature',
			sha: 'abc',
			kind: 'review',
			reasons: ['stale', 'worktreeHasChanges'],
			ownCommits: 2,
			upstream: { name: 'origin/feature', state: 'tracking', sha: 'remote' },
			worktree: { path: '/wt', hasWorkingChanges: true, agentActive: false },
		};

		test('ignores the order of the reasons and fields that carry no consequence', () => {
			assert.strictEqual(
				getBranchCleanupItemSignature({ ...base, reasons: ['worktreeHasChanges', 'stale'] }),
				getBranchCleanupItemSignature(base),
			);
			assert.strictEqual(
				getBranchCleanupItemSignature({ ...base, lastCommitDate: 1, mergedInto: 'main' }),
				getBranchCleanupItemSignature(base),
			);
		});

		test('changes with every consequence', () => {
			const variants: BranchCleanupScanItem[] = [
				{ ...base, sha: 'moved' },
				{ ...base, kind: 'safe' },
				{ ...base, reasons: ['stale'] },
				{ ...base, ownCommits: 3 },
				{ ...base, ownCommits: undefined },
				{ ...base, worktree: { path: '/wt', hasWorkingChanges: false, agentActive: false } },
				{ ...base, worktree: { path: '/wt', hasWorkingChanges: undefined, agentActive: false } },
				{ ...base, worktree: { path: '/wt', hasWorkingChanges: true, agentActive: true } },
				{ ...base, upstream: { name: 'origin/feature', state: 'gone', sha: 'remote' } },
				{ ...base, upstream: { name: 'origin/feature', state: 'tracking', sha: 'moved' } },
				{ ...base, upstream: undefined },
			];
			const signatures = new Set([base, ...variants].map(getBranchCleanupItemSignature));

			assert.strictEqual(signatures.size, variants.length + 1);
		});
	});

	suite('decideBranchCleanupDelete', () => {
		function scanned(overrides: Partial<BranchCleanupScanItem> = {}): BranchCleanupScanItem {
			return { type: 'branch', name: 'feature', sha: 'abc', kind: 'safe', reasons: ['merged'], ...overrides };
		}

		function scannedWithWorktree(
			worktreeOverrides: Partial<NonNullable<BranchCleanupScanItem['worktree']>> = {},
		): BranchCleanupScanItem {
			return scanned({
				worktree: { path: '/wt', hasWorkingChanges: false, agentActive: false, ...worktreeOverrides },
			});
		}

		function fresh(overrides: Partial<BranchCleanupDeleteFacts> = {}): BranchCleanupDeleteFacts {
			return {
				sha: 'abc',
				current: false,
				isDefault: false,
				protected: false,
				checkedOutPaths: [],
				worktree: undefined,
				...overrides,
			};
		}

		function freshWorktree(
			overrides: Partial<NonNullable<BranchCleanupDeleteFacts['worktree']>> = {},
		): BranchCleanupDeleteFacts {
			return fresh({
				checkedOutPaths: ['/wt'],
				worktree: {
					branch: 'feature',
					opened: false,
					isDefault: false,
					locked: false,
					prunable: false,
					reachable: undefined,
					hasWorkingChanges: false,
					agentActive: false,
					...overrides,
				},
			});
		}

		test('deletes an unchanged branch without a worktree', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh()), {
				action: 'delete',
				removeWorktree: false,
				forceWorktree: false,
			});
		});

		test('skips a branch that is gone or moved since the scan', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ sha: undefined })), {
				action: 'skip',
				reason: 'changed',
			});
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ sha: 'moved' })), {
				action: 'skip',
				reason: 'changed',
			});
		});

		test('skips a branch that became current, default, or protected', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ current: true })), {
				action: 'skip',
				reason: 'current',
			});
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ isDefault: true })), {
				action: 'skip',
				reason: 'default',
			});
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ protected: true })), {
				action: 'skip',
				reason: 'protected',
			});
		});

		test('skips a branch now checked out in a worktree the scan did not cover', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scanned(), fresh({ checkedOutPaths: ['/new'] })), {
				action: 'skip',
				reason: 'checkedOut',
			});
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), fresh({ checkedOutPaths: ['/wt', '/new'] })),
				{ action: 'skip', reason: 'checkedOut' },
			);
		});

		test('removes the scanned worktree first, without force when it was and is clean', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree()), {
				action: 'delete',
				removeWorktree: true,
				forceWorktree: false,
			});
		});

		test('only deletes the branch when its worktree record is already gone', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scannedWithWorktree(), fresh()), {
				action: 'delete',
				removeWorktree: false,
				forceWorktree: false,
			});
		});

		test('skips when the worktree now has a different branch, is open, or is the main worktree', () => {
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ branch: 'other' })),
				{
					action: 'skip',
					reason: 'worktreeChanged',
				},
			);
			assert.deepStrictEqual(decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ opened: true })), {
				action: 'skip',
				reason: 'worktreeOpened',
			});
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ isDefault: true })),
				{
					action: 'skip',
					reason: 'worktreeDefault',
				},
			);
		});

		test('never removes a locked worktree, even when the scan already saw it locked', () => {
			assert.deepStrictEqual(decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ locked: true })), {
				action: 'skip',
				reason: 'worktreeLocked',
			});
			assert.deepStrictEqual(
				decideBranchCleanupDelete(
					{ ...scannedWithWorktree(), kind: 'review', reasons: ['worktreeLocked'] },
					freshWorktree({ locked: true }),
				),
				{ action: 'skip', reason: 'worktreeLocked' },
			);
		});

		test('skips a worktree that gained changes the user did not confirm', () => {
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ hasWorkingChanges: true })),
				{ action: 'skip', reason: 'worktreeChanged' },
			);
		});

		test('forces only a worktree whose changes the user confirmed', () => {
			for (const confirmed of [true, undefined]) {
				assert.deepStrictEqual(
					decideBranchCleanupDelete(
						scannedWithWorktree({ hasWorkingChanges: confirmed }),
						freshWorktree({ hasWorkingChanges: true }),
					),
					{ action: 'delete', removeWorktree: true, forceWorktree: true },
				);
			}

			assert.deepStrictEqual(
				decideBranchCleanupDelete(
					scannedWithWorktree({ hasWorkingChanges: true }),
					freshWorktree({ hasWorkingChanges: false }),
				),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
				'a worktree that is clean again needs no force',
			);
			assert.deepStrictEqual(
				decideBranchCleanupDelete(
					scannedWithWorktree({ hasWorkingChanges: true }),
					freshWorktree({ prunable: true, hasWorkingChanges: false }),
				),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
				'a worktree whose folder is gone needs no force',
			);
		});

		test('skips a worktree whose folder was missing at the scan but is back now', () => {
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree({ prunable: true }), freshWorktree({ prunable: false })),
				{ action: 'skip', reason: 'changed' },
			);
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree({ prunable: true }), freshWorktree({ prunable: true })),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
			);
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree({ prunable: false }), freshWorktree({ prunable: true })),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
			);
		});

		test('leaves an unconfirmed worktree with unknown changes to git, without force', () => {
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ hasWorkingChanges: undefined })),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
			);
		});

		test('skips a worktree an agent attached to after the scan, but not one the user confirmed', () => {
			assert.deepStrictEqual(
				decideBranchCleanupDelete(scannedWithWorktree(), freshWorktree({ agentActive: true })),
				{ action: 'skip', reason: 'agentAttached' },
			);
			assert.deepStrictEqual(
				decideBranchCleanupDelete(
					scannedWithWorktree({ agentActive: true }),
					freshWorktree({ agentActive: true }),
				),
				{ action: 'delete', removeWorktree: true, forceWorktree: false },
			);
		});

		suite('orphaned worktree records', () => {
			const orphan: BranchCleanupScanItem = {
				type: 'worktree',
				name: 'orphan',
				sha: 'def',
				kind: 'safe',
				reasons: ['worktreePrunable'],
				worktree: { path: '/orphan', hasWorkingChanges: false, agentActive: false },
			};

			function orphanFacts(
				overrides: Partial<NonNullable<BranchCleanupDeleteFacts['worktree']>> | undefined,
			): BranchCleanupDeleteFacts {
				return fresh({
					sha: 'def',
					worktree:
						overrides != null
							? {
									branch: undefined,
									opened: false,
									isDefault: false,
									locked: false,
									prunable: true,
									reachable: true,
									hasWorkingChanges: undefined,
									agentActive: false,
									...overrides,
								}
							: undefined,
				});
			}

			test('prunes a record whose folder is still missing', () => {
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts({})), {
					action: 'delete',
					removeWorktree: true,
					forceWorktree: false,
				});
			});

			test('skips a record that is gone, came back, is locked, or is open', () => {
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts(undefined)), {
					action: 'skip',
					reason: 'changed',
				});
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts({ prunable: false })), {
					action: 'skip',
					reason: 'changed',
				});
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts({ locked: true })), {
					action: 'skip',
					reason: 'worktreeLocked',
				});
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts({ opened: true })), {
					action: 'skip',
					reason: 'worktreeOpened',
				});
			});

			test('skips a detached record whose commit no ref holds anymore, or that could not be checked', () => {
				for (const reachable of [false, undefined]) {
					assert.deepStrictEqual(decideBranchCleanupDelete(orphan, orphanFacts({ reachable: reachable })), {
						action: 'skip',
						reason: 'changed',
					});
				}
			});

			test('skips a detached record whose commit changed', () => {
				assert.deepStrictEqual(decideBranchCleanupDelete(orphan, { ...orphanFacts({}), sha: 'other' }), {
					action: 'skip',
					reason: 'changed',
				});
			});

			test('prunes a detached record whose lost commit was shown in the check', () => {
				const unreachable: BranchCleanupScanItem = {
					...orphan,
					kind: 'review',
					reasons: ['worktreeDetachedUnreachable', 'worktreePrunable'],
				};
				for (const reachable of [true, false, undefined]) {
					assert.deepStrictEqual(
						decideBranchCleanupDelete(unreachable, orphanFacts({ reachable: reachable })),
						{ action: 'delete', removeWorktree: true, forceWorktree: false },
					);
				}
				assert.deepStrictEqual(decideBranchCleanupDelete(unreachable, { ...orphanFacts({}), sha: 'other' }), {
					action: 'skip',
					reason: 'changed',
				});
			});

			test('prunes a record with a branch whatever its commit', () => {
				assert.deepStrictEqual(
					decideBranchCleanupDelete(orphan, {
						...orphanFacts({ branch: 'feature', reachable: undefined }),
						sha: 'moved',
					}),
					{ action: 'delete', removeWorktree: true, forceWorktree: false },
				);
			});
		});
	});

	suite('delete failure mapping', () => {
		test('maps a worktree git refused to keep to a skip, and anything else to a failure', () => {
			assert.deepStrictEqual(
				getBranchCleanupWorktreeDeleteFailure(new WorktreeDeleteError({ reason: 'uncommittedChanges' })),
				{ status: 'skipped', reason: 'worktreeChanged' },
			);
			assert.deepStrictEqual(
				getBranchCleanupWorktreeDeleteFailure(new WorktreeDeleteError({ reason: 'locked' })),
				{
					status: 'skipped',
					reason: 'worktreeLocked',
				},
			);
			assert.deepStrictEqual(
				getBranchCleanupWorktreeDeleteFailure(new WorktreeDeleteError({ reason: 'defaultWorkingTree' })),
				{ status: 'skipped', reason: 'worktreeDefault' },
			);
			assert.deepStrictEqual(
				getBranchCleanupWorktreeDeleteFailure(new WorktreeDeleteError({ reason: 'notAWorktree' })),
				{ status: 'skipped', reason: 'worktreeFolderPresent' },
			);
			assert.deepStrictEqual(
				getBranchCleanupWorktreeDeleteFailure(new WorktreeDeleteError({ reason: 'directoryNotEmpty' })),
				{ status: 'skipped', reason: 'worktreeChanged' },
			);
			assert.deepStrictEqual(getBranchCleanupWorktreeDeleteFailure(new Error('boom')), {
				status: 'failed',
				reason: 'error',
			});
		});

		test('maps a lost compare-and-delete to changed, and a checked-out branch to checkedOut', () => {
			for (const reason of ['conflict', 'notFound'] as const) {
				assert.deepStrictEqual(
					getBranchCleanupBranchDeleteFailure(
						new ReferenceUpdateError({ reason: reason, action: 'delete', ref: 'refs/heads/feature' }),
					),
					{ status: 'skipped', reason: 'changed' },
				);
			}
			assert.deepStrictEqual(
				getBranchCleanupBranchDeleteFailure(
					new ReferenceUpdateError({ reason: 'checkedOut', action: 'delete', ref: 'refs/heads/feature' }),
				),
				{ status: 'skipped', reason: 'checkedOut' },
			);
			assert.deepStrictEqual(
				getBranchCleanupBranchDeleteFailure(
					new ReferenceUpdateError({ reason: 'invalidRef', action: 'delete', ref: 'refs/heads/feature' }),
				),
				{ status: 'failed', reason: 'error' },
			);
		});
	});

	suite('summarizeBranchCleanupDelete', () => {
		function item(overrides: Partial<BranchCleanupDeleteItem>): BranchCleanupDeleteItem {
			return { type: 'branch', name: 'b', sha: 's', status: 'pending', ...overrides };
		}

		test('counts items by status and remote branches by outcome', () => {
			assert.deepStrictEqual(
				summarizeBranchCleanupDelete([
					item({ status: 'deleted', remote: { name: 'origin/a', status: 'deleted' } }),
					item({ status: 'deleted', remote: { name: 'origin/b', status: 'failed', reason: 'error' } }),
					item({ status: 'deleted', remote: { name: 'origin/c', status: 'skipped', reason: 'remoteAhead' } }),
					item({ status: 'deleted' }),
					item({ status: 'failed', reason: 'error' }),
					item({ status: 'skipped', reason: 'changed' }),
					item({ status: 'running' }),
					item({ status: 'pending' }),
				]),
				{
					total: 8,
					pending: 2,
					deleted: 4,
					failed: 1,
					skipped: 1,
					remotesDeleted: 1,
					remotesFailed: 1,
					remotesSkipped: 1,
				},
			);
		});
	});
});
