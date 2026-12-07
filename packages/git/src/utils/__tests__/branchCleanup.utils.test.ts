import * as assert from 'assert';
import type { BranchCleanupFacts, BranchCleanupOptions, BranchCleanupResult } from '../branchCleanup.utils.js';
import {
	classifyBranchForCleanup,
	classifyWorktreeForCleanup,
	compareBranchCleanupItems,
	isProtectedBranchName,
	summarizeBranchCleanup,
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
			['squashed', { merged: { kind: 'squashed', into: 'main' } }, ['squashMerged']],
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
			['agent active', { worktree: worktree({ agentActive: true }) }, ['worktreeAgentActive']],
			['has changes', { worktree: worktree({ hasWorkingChanges: true }) }, ['worktreeHasChanges']],
			['changes unknown', { worktree: worktree({ hasWorkingChanges: undefined }) }, ['worktreeChangesUnknown']],
			['locked', { worktree: worktree({ locked: true }) }, ['worktreeLocked']],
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
					merged: { kind: 'squashed' },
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
					'squashMerged',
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

	suite('classifyWorktreeForCleanup', () => {
		const base = { path: '/wt', prunable: true, opened: false, isDefault: false, hasBranch: false };

		test('prunable orphan is safe', () => {
			assert.deepStrictEqual(classifyWorktreeForCleanup(base), { kind: 'safe', reasons: ['worktreePrunable'] });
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
				{ kind: 'safe', reasons: ['squashMerged'] },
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
});
