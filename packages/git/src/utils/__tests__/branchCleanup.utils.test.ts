import * as assert from 'assert';
import type { GitBranchReference } from '../../models/reference.js';
import type {
	BranchCleanupBranchEntry,
	BranchCleanupFacts,
	BranchCleanupOptions,
	BranchCleanupResult,
	BranchCleanupWorktreeEntry,
} from '../branchCleanup.utils.js';
import {
	classifyBranchForCleanup,
	classifyWorktreeForCleanup,
	compareBranchCleanupItems,
	createBranchCleanupFacts,
	createBranchCleanupScan,
	getAgentActiveWorktreePaths,
	getBranchCleanupMergedState,
	getBranchCleanupUpstreamState,
	isProtectedBranchName,
	isWorktreeAgentActive,
	resolveBranchCleanupDefaultTarget,
	selectBranchCleanupTarget,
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

		test('a medium-confidence squash detection stays unknown', () => {
			assert.deepStrictEqual(getBranchCleanupMergedState({ merged: true, confidence: 'medium' }, 'origin/main'), {
				kind: 'unknown',
			});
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
			return { facts: facts(overrides), upstreamName: upstreamName };
		}

		function worktreeEntry(overrides: Partial<BranchCleanupWorktreeEntry> = {}): BranchCleanupWorktreeEntry {
			return {
				path: '/orphan',
				prunable: true,
				opened: false,
				isDefault: false,
				hasBranch: false,
				name: 'orphan',
				sha: 'def',
				hasWorkingChanges: false,
				agentActive: false,
				...overrides,
			};
		}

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
			assert.deepStrictEqual(done.upstream, { name: 'origin/done', state: 'tracking' });
			assert.deepStrictEqual(old.reasons, ['upstreamGoneWithOwnCommits', 'stale']);
			assert.deepStrictEqual(old.upstream, { name: 'origin/old', state: 'gone' });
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
			});
			assert.deepStrictEqual(scan.summary, { safe: 2, review: 0 });
		});
	});
});
