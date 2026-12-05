import * as assert from 'assert';
import { GitGraphRowContextFlags } from '@gitlens/git/models/graph.js';
import type {
	GitCherryPickStatus,
	GitMergeStatus,
	GitPausedOperationStatus,
	GitRebaseStatus,
	GitRevertStatus,
} from '@gitlens/git/models/pausedOperationStatus.js';
import { PullRequestMergeQueueState } from '@gitlens/git/models/pullRequest.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import type { GraphCurrentBranchMergeTarget, GraphWipState } from '../../../../../plus/graph/protocol.js';
import type { GitActions, GitActionsInput } from '../gitActions.utils.js';
import {
	fetchStaleThreshold,
	getGitActions,
	getGitActionsJumps,
	getGitActionsLayoutKey,
	hasGitActionsMenuItems,
} from '../gitActions.utils.js';

const repoPath = '/repo';
const branchName = 'feature/checkout';
const tipSha = '1111111111111111111111111111111111111111';
const otherSha = '2222222222222222222222222222222222222222';
const now = 1_000_000_000_000;

const branch = { repoPath: repoPath, name: branchName, sha: tipSha, detached: false };
const branchRef = { repoPath: repoPath, name: branchName, sha: tipSha };

type BranchStateInput = NonNullable<GitActionsInput['branchState']>;

function tracked(ahead: number, behind: number, overrides?: Partial<BranchStateInput>): BranchStateInput {
	return {
		ahead: ahead,
		behind: behind,
		upstream: `origin/${branchName}`,
		upstreamSha: otherSha,
		hasRemotes: true,
		branch: branchRef,
		...overrides,
	};
}

function unpublished(overrides?: Partial<BranchStateInput>): BranchStateInput {
	return { ahead: 0, behind: 0, upstream: undefined, hasRemotes: true, branch: branchRef, ...overrides };
}

function verdict(overrides?: Partial<GraphCurrentBranchMergeTarget>): GraphCurrentBranchMergeTarget {
	return {
		repoPath: repoPath,
		branch: branchName,
		tipSha: tipSha,
		targetRef: 'main',
		generation: 1,
		status: undefined,
		...overrides,
	};
}

function landedVerdict(): GraphCurrentBranchMergeTarget {
	return verdict({
		status: {
			repoPath: repoPath,
			id: `${repoPath}|heads/main`,
			sha: otherSha,
			name: 'main',
			landed: { via: 'pr', confidence: 'highest', pullRequest: { id: '42', url: 'https://example.test/pr/42' } },
			targetBranch: 'main',
			baseBranch: undefined,
			defaultBranch: 'main',
		},
	});
}

function input(overrides?: Partial<GitActionsInput>): GitActionsInput {
	return {
		branchState: tracked(0, 0),
		branch: branch,
		mergeTarget: verdict(),
		wipState: undefined,
		lastFetched: now - 60_000,
		...overrides,
	};
}

function dirty(overrides?: Partial<GraphWipState>): GraphWipState {
	return { workDirStats: { added: 1, deleted: 0, modified: 1 }, ...overrides };
}

function primaryOf(actions: GitActions): { action: string; tint: string } | undefined {
	const primary = actions.primary;
	return primary != null ? { action: primary.action, tint: primary.tint } : undefined;
}

function createRebase(total: number = 7): GitRebaseStatus {
	return {
		type: 'rebase',
		repoPath: repoPath,
		mergeBase: undefined,
		HEAD: createReference(otherSha, repoPath, { refType: 'revision' }),
		onto: createReference(otherSha, repoPath, { refType: 'revision' }),
		source: createReference(otherSha, repoPath, { refType: 'revision' }),
		current: createReference('main', repoPath, { refType: 'branch', name: 'main', remote: false }),
		incoming: createReference(branchName, repoPath, { refType: 'branch', name: branchName, remote: false }),
		steps: {
			current: {
				number: total === 0 ? 0 : 3,
				commit: createReference(otherSha, repoPath, { refType: 'revision' }),
			},
			total: total,
		},
		hasStarted: total !== 0,
		isPaused: true,
		isInteractive: false,
	};
}

function createMerge(): GitMergeStatus {
	return {
		type: 'merge',
		repoPath: repoPath,
		mergeBase: undefined,
		HEAD: createReference(tipSha, repoPath, { refType: 'revision' }),
		current: createReference('main', repoPath, { refType: 'branch', name: 'main', remote: false }),
		incoming: createReference(branchName, repoPath, { refType: 'branch', name: branchName, remote: false }),
	};
}

function createCherryPick(): GitCherryPickStatus {
	return {
		type: 'cherry-pick',
		repoPath: repoPath,
		mergeBase: undefined,
		HEAD: createReference(otherSha, repoPath, { refType: 'revision' }),
		current: createReference('main', repoPath, { refType: 'branch', name: 'main', remote: false }),
		incoming: createReference(otherSha, repoPath, { refType: 'revision' }),
	};
}

function createRevert(): GitRevertStatus {
	return {
		type: 'revert',
		repoPath: repoPath,
		mergeBase: undefined,
		HEAD: createReference(otherSha, repoPath, { refType: 'revision' }),
		current: createReference('main', repoPath, { refType: 'branch', name: 'main', remote: false }),
		incoming: createReference(otherSha, repoPath, { refType: 'revision' }),
	};
}

const pausedOperations: readonly GitPausedOperationStatus[] = [
	createRebase(),
	createMerge(),
	createCherryPick(),
	createRevert(),
];

const queued = {
	state: 'opened',
	mergeQueue: { state: PullRequestMergeQueueState.Queued, url: 'https://example.test/queue/main' },
} as const;

suite('graph/actions/gitActions.utils', () => {
	suite('getGitActions — the primary by state', () => {
		test('behind: Pull, behind tint, with the Fetch icon beside it', () => {
			const actions = getGitActions(input({ branchState: tracked(0, 2) }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'pull', tint: 'behind' });
			assert.deepStrictEqual(actions.primary, { action: 'pull', tint: 'behind', behind: 2, ahead: 0 });
			assert.strictEqual(actions.forcePush, false);
			assert.strictEqual(actions.fetch, true);
		});

		test('ahead: Push, ahead tint', () => {
			const actions = getGitActions(input({ branchState: tracked(3, 0) }), now);

			assert.deepStrictEqual(actions.primary, { action: 'push', tint: 'ahead', ahead: 3 });
			assert.strictEqual(actions.forcePush, false);
			assert.strictEqual(actions.fetch, true);
		});

		test('diverged: Pull with both counts, diverged tint, and Force Push beside it', () => {
			const actions = getGitActions(input({ branchState: tracked(2, 1) }), now);

			assert.deepStrictEqual(actions.primary, { action: 'pull', tint: 'diverged', behind: 1, ahead: 2 });
			assert.strictEqual(actions.forcePush, true);
			assert.strictEqual(actions.fetch, true);
		});

		test('no upstream with remotes: Publish Branch, filled, with the Fetch icon beside it', () => {
			const actions = getGitActions(input({ branchState: unpublished() }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'publish-branch', tint: 'filled' });
			assert.strictEqual(actions.fetch, true);
		});

		test('no remotes: Publish Repository, filled, and no Fetch anywhere', () => {
			const actions = getGitActions(input({ branchState: unpublished({ hasRemotes: false }) }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'publish-repository', tint: 'filled' });
			assert.strictEqual(actions.fetch, false);
		});

		for (const pausedOp of pausedOperations) {
			test(`paused ${pausedOp.type} with conflicts: Resolve N Conflicts, red`, () => {
				const actions = getGitActions(
					input({
						branchState: tracked(2, 1),
						wipState: dirty({ pausedOpStatus: pausedOp, hasConflicts: true, conflictsCount: 3 }),
					}),
					now,
				);

				assert.deepStrictEqual(actions.primary, {
					action: 'resolve',
					tint: 'conflict',
					conflictsCount: 3,
					pausedOp: pausedOp,
				});
				assert.strictEqual(actions.forcePush, false);
				assert.strictEqual(actions.fetch, true);
				assert.strictEqual(actions.stash, false);
			});

			test(`paused ${pausedOp.type}, ready: Continue, green`, () => {
				const actions = getGitActions(
					input({ wipState: { pausedOpStatus: pausedOp, hasConflicts: false } }),
					now,
				);

				assert.deepStrictEqual(actions.primary, {
					action: 'continue',
					tint: 'ready',
					variant: 'ready',
					pausedOp: pausedOp,
				});
			});
		}

		test('a rebase that has not reached its first step: Continue, in the operation tint', () => {
			const pausedOp = createRebase(0);
			const actions = getGitActions(input({ wipState: { pausedOpStatus: pausedOp } }), now);

			assert.deepStrictEqual(actions.primary, {
				action: 'continue',
				tint: 'operation',
				variant: 'pending',
				pausedOp: pausedOp,
			});
		});

		test('stash-pop conflict (conflicts with no paused operation): Resolve N Conflicts, red', () => {
			const actions = getGitActions(input({ wipState: dirty({ hasConflicts: true, conflictsCount: 1 }) }), now);

			assert.deepStrictEqual(actions.primary, {
				action: 'resolve',
				tint: 'conflict',
				conflictsCount: 1,
				pausedOp: undefined,
			});
			assert.strictEqual(actions.stash, false);
		});

		test('up to date, fetched recently: Fetch is the primary, quiet', () => {
			const actions = getGitActions(input({ lastFetched: now - 8 * 60_000 }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
			assert.strictEqual(actions.forcePush, false);
		});

		test('up to date, last fetched more than the stale threshold ago: Fetch is the primary, filled', () => {
			const actions = getGitActions(input({ lastFetched: now - fetchStaleThreshold - 1 }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'filled' });
		});

		test('up to date, exactly at the stale threshold: still quiet', () => {
			const actions = getGitActions(input({ lastFetched: now - fetchStaleThreshold }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('up to date, never fetched: quiet, since the age is unknown', () => {
			assert.deepStrictEqual(primaryOf(getGitActions(input({ lastFetched: undefined }), now)), {
				action: 'fetch',
				tint: 'quiet',
			});
			assert.deepStrictEqual(primaryOf(getGitActions(input({ lastFetched: 0 }), now)), {
				action: 'fetch',
				tint: 'quiet',
			});
		});

		test('landed with its upstream gone: Fetch, never Publish', () => {
			const actions = getGitActions(input({ branchState: unpublished(), mergeTarget: landedVerdict() }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('landed and diverged: Fetch, with no Force Push', () => {
			const actions = getGitActions(input({ branchState: tracked(2, 1), mergeTarget: landedVerdict() }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
			assert.strictEqual(actions.forcePush, false);
		});

		test('landed and only behind: Pull is still offered', () => {
			const actions = getGitActions(input({ branchState: tracked(0, 2), mergeTarget: landedVerdict() }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'pull', tint: 'behind' });
		});

		test('in a merge queue and ahead: Fetch, no Push', () => {
			const actions = getGitActions(input({ branchState: tracked(2, 0, { pr: queued }) }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('in a merge queue and diverged: Pull, with no Force Push', () => {
			const actions = getGitActions(input({ branchState: tracked(2, 1, { pr: queued }) }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'pull', tint: 'diverged' });
			assert.strictEqual(actions.forcePush, false);
		});

		test('landed check pending and ahead: Fetch, no Push', () => {
			const actions = getGitActions(
				input({ branchState: tracked(2, 0), mergeTarget: verdict({ pending: true }) }),
				now,
			);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('no verdict for the branch yet and ahead: Fetch, no Push', () => {
			assert.deepStrictEqual(
				primaryOf(getGitActions(input({ branchState: tracked(2, 0), mergeTarget: undefined }), now)),
				{ action: 'fetch', tint: 'quiet' },
			);
			assert.deepStrictEqual(
				primaryOf(
					getGitActions(
						input({ branchState: tracked(2, 0), mergeTarget: verdict({ branch: 'some/other' }) }),
						now,
					),
				),
				{ action: 'fetch', tint: 'quiet' },
			);
		});

		test('landed check pending with its upstream gone: Fetch, never Publish', () => {
			const actions = getGitActions(
				input({ branchState: unpublished(), mergeTarget: verdict({ pending: true }) }),
				now,
			);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('a verdict decided while the upstream was live, upstream now gone: Fetch, never Publish', () => {
			const actions = getGitActions(
				input({ branchState: unpublished(), mergeTarget: verdict({ liveUpstream: true }) }),
				now,
			);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('worktree rebind in flight (no branch state): Fetch', () => {
			const actions = getGitActions(input({ branchState: undefined }), now);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
			assert.strictEqual(actions.fetch, true);
		});

		test('detached HEAD: Fetch, never Publish', () => {
			const actions = getGitActions(
				input({
					branchState: unpublished({ branch: undefined }),
					branch: { ...branch, name: '(1111111…)', detached: true },
				}),
				now,
			);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'quiet' });
		});

		test('detached HEAD, stale: Fetch, filled', () => {
			const actions = getGitActions(
				input({
					branchState: unpublished({ branch: undefined }),
					branch: { ...branch, detached: true },
					lastFetched: now - fetchStaleThreshold - 1,
				}),
				now,
			);

			assert.deepStrictEqual(primaryOf(actions), { action: 'fetch', tint: 'filled' });
		});

		test('detached HEAD with no remotes: no primary, since there is nothing to fetch or publish', () => {
			const actions = getGitActions(
				input({
					branchState: unpublished({ branch: undefined, hasRemotes: false }),
					branch: { ...branch, detached: true },
				}),
				now,
			);

			assert.strictEqual(actions.primary, undefined);
		});

		test('Publish never shows mid-operation, even without an upstream', () => {
			const ready = getGitActions(
				input({ branchState: unpublished(), wipState: { pausedOpStatus: createMerge() } }),
				now,
			);
			assert.strictEqual(ready.primary?.action, 'continue');

			const conflicted = getGitActions(
				input({
					branchState: unpublished(),
					wipState: { pausedOpStatus: createRebase(), hasConflicts: true, conflictsCount: 2 },
				}),
				now,
			);
			assert.strictEqual(conflicted.primary?.action, 'resolve');
		});

		test('a rebase on a detached HEAD still leads with the operation, not Fetch', () => {
			const actions = getGitActions(
				input({ branch: { ...branch, detached: true }, wipState: { pausedOpStatus: createRebase() } }),
				now,
			);

			assert.strictEqual(actions.primary?.action, 'continue');
		});
	});

	suite('getGitActions — Stash', () => {
		test('offered when the working tree is dirty and not conflicted', () => {
			assert.strictEqual(getGitActions(input({ wipState: dirty() }), now).stash, true);
		});

		test('not offered on a clean working tree', () => {
			assert.strictEqual(getGitActions(input({ wipState: undefined }), now).stash, false);
			assert.strictEqual(
				getGitActions(input({ wipState: { workDirStats: { added: 0, deleted: 0, modified: 0 } } }), now).stash,
				false,
			);
		});

		test('not offered during a paused operation, even when ready', () => {
			assert.strictEqual(
				getGitActions(input({ wipState: dirty({ pausedOpStatus: createMerge() }) }), now).stash,
				false,
			);
		});

		test('counts renames as changes', () => {
			assert.strictEqual(
				getGitActions(
					input({ wipState: { workDirStats: { added: 0, deleted: 0, modified: 0, renamed: 1 } } }),
					now,
				).stash,
				true,
			);
		});
	});

	suite('getGitActions — Push while conflicted', () => {
		test('a stash-pop conflict while ahead: Resolve leads, and Push is still offered', () => {
			const actions = getGitActions(
				input({ branchState: tracked(2, 0), wipState: dirty({ hasConflicts: true, conflictsCount: 1 }) }),
				now,
			);

			assert.strictEqual(actions.primary?.action, 'resolve');
			assert.deepStrictEqual(actions.push, { ahead: 2 });
			assert.strictEqual(actions.forcePush, false);
		});

		test('a stash-pop conflict while diverged: no Push, since git would reject it, and never Pull', () => {
			const actions = getGitActions(
				input({ branchState: tracked(2, 1), wipState: dirty({ hasConflicts: true, conflictsCount: 1 }) }),
				now,
			);

			assert.strictEqual(actions.primary?.action, 'resolve');
			assert.strictEqual(actions.push, undefined);
			assert.strictEqual(actions.forcePush, false);
		});

		test('a stash-pop conflict while up to date: no Push', () => {
			const actions = getGitActions(
				input({ branchState: tracked(0, 0), wipState: dirty({ hasConflicts: true, conflictsCount: 1 }) }),
				now,
			);

			assert.strictEqual(actions.push, undefined);
		});

		test('a stash-pop conflict follows the same withholding as Push: landed, pending or queued', () => {
			const conflicted = dirty({ hasConflicts: true, conflictsCount: 1 });

			assert.strictEqual(
				getGitActions(
					input({ branchState: tracked(2, 0), mergeTarget: landedVerdict(), wipState: conflicted }),
					now,
				).push,
				undefined,
			);
			assert.strictEqual(
				getGitActions(
					input({
						branchState: tracked(2, 0),
						mergeTarget: verdict({ pending: true }),
						wipState: conflicted,
					}),
					now,
				).push,
				undefined,
			);
			assert.strictEqual(
				getGitActions(input({ branchState: tracked(2, 0, { pr: queued }), wipState: conflicted }), now).push,
				undefined,
			);
		});

		test('a stash-pop conflict on a detached HEAD: no Push', () => {
			const actions = getGitActions(
				input({
					branchState: tracked(2, 0),
					branch: { ...branch, detached: true },
					wipState: dirty({ hasConflicts: true, conflictsCount: 1 }),
				}),
				now,
			);

			assert.strictEqual(actions.push, undefined);
		});

		for (const pausedOp of pausedOperations) {
			test(`paused ${pausedOp.type} while ahead: no Push, conflicted or not`, () => {
				for (const hasConflicts of [true, false]) {
					const actions = getGitActions(
						input({
							branchState: tracked(2, 0),
							wipState: dirty({
								pausedOpStatus: pausedOp,
								hasConflicts: hasConflicts,
								conflictsCount: 1,
							}),
						}),
						now,
					);

					assert.strictEqual(actions.push, undefined, `hasConflicts: ${hasConflicts}`);
				}
			});
		}

		test('not offered alongside an ordinary primary', () => {
			assert.strictEqual(getGitActions(input({ branchState: tracked(2, 0) }), now).push, undefined);
			assert.strictEqual(getGitActions(input({ branchState: tracked(2, 1) }), now).push, undefined);
		});
	});

	suite('hasGitActionsMenuItems', () => {
		test('a primary always gives the menu a row', () => {
			const value = input({ branchState: tracked(0, 2) });
			assert.strictEqual(hasGitActionsMenuItems(getGitActions(value, now), value), true);
		});

		test('detached HEAD with no remotes: no primary, but the menu still has rows', () => {
			const value = input({
				branchState: unpublished({ branch: undefined, hasRemotes: false }),
				branch: { ...branch, detached: true },
			});
			const actions = getGitActions(value, now);

			assert.strictEqual(actions.primary, undefined);
			assert.strictEqual(hasGitActionsMenuItems(actions, value), true);
		});

		test('no remotes with the landed check pending: no primary, but the menu still has rows', () => {
			const value = input({
				branchState: unpublished({ hasRemotes: false }),
				mergeTarget: verdict({ pending: true }),
				wipState: dirty(),
			});
			const actions = getGitActions(value, now);

			assert.strictEqual(actions.primary, undefined);
			assert.strictEqual(actions.stash, true);
			assert.strictEqual(hasGitActionsMenuItems(actions, value), true);
		});

		test('nothing to act on and nowhere to jump: no rows', () => {
			const value = input({
				branchState: unpublished({ hasRemotes: false }),
				branch: { repoPath: repoPath, name: branchName, detached: false },
				mergeTarget: verdict({ pending: true }),
			});
			const actions = getGitActions(value, now);

			assert.strictEqual(actions.primary, undefined);
			assert.strictEqual(hasGitActionsMenuItems(actions, value), false);
		});
	});

	suite('getGitActionsLayoutKey', () => {
		test('changes with the primary even when the counts match', () => {
			const publish = getGitActions(input({ branchState: unpublished() }), now);
			const pull = getGitActions(input({ branchState: tracked(0, 2) }), now);

			assert.notStrictEqual(getGitActionsLayoutKey(publish), getGitActionsLayoutKey(pull));
		});

		test('changes with the counts', () => {
			assert.notStrictEqual(
				getGitActionsLayoutKey(getGitActions(input({ branchState: tracked(0, 2) }), now)),
				getGitActionsLayoutKey(getGitActions(input({ branchState: tracked(0, 12) }), now)),
			);
		});

		test('changes when Force Push appears beside Pull', () => {
			assert.notStrictEqual(
				getGitActionsLayoutKey(getGitActions(input({ branchState: tracked(2, 1) }), now)),
				getGitActionsLayoutKey(getGitActions(input({ branchState: tracked(2, 1, { pr: queued }) }), now)),
			);
		});

		test('ignores the Fetch tint, which changes no width', () => {
			assert.strictEqual(
				getGitActionsLayoutKey(getGitActions(input({ lastFetched: now - 60_000 }), now)),
				getGitActionsLayoutKey(getGitActions(input({ lastFetched: now - fetchStaleThreshold - 1 }), now)),
			);
		});
	});

	suite('getGitActionsJumps', () => {
		const noRows = () => undefined;

		test('offers a jump only when it has a target', () => {
			const upToDate = getGitActionsJumps(input(), noRows, branchName);
			assert.notStrictEqual(upToDate.upstream, undefined);
			assert.notStrictEqual(upToDate.head, undefined);
			assert.strictEqual(upToDate.incoming, undefined);
			assert.strictEqual(upToDate.outgoing, undefined);

			const diverged = getGitActionsJumps(input({ branchState: tracked(2, 3) }), noRows, branchName);
			assert.notStrictEqual(diverged.incoming, undefined);
			assert.notStrictEqual(diverged.outgoing, undefined);

			const local = getGitActionsJumps(
				input({ branchState: unpublished(), branch: { ...branch, sha: undefined } }),
				noRows,
				branchName,
			);
			assert.strictEqual(local.upstream, undefined);
			assert.strictEqual(local.head, undefined);
		});

		test('resolves the upstream and HEAD jumps to their tips', () => {
			const jumps = getGitActionsJumps(input({ branchState: tracked(1, 1) }), noRows, branchName);

			assert.strictEqual(jumps.upstream?.resolve(), otherSha);
			assert.strictEqual(jumps.head?.resolve(), tipSha);
		});

		test('resolves the oldest incoming and outgoing commits from the rows at click time', () => {
			let rows: { sha: string; contexts?: { flags?: GitGraphRowContextFlags } }[] | undefined;
			const jumps = getGitActionsJumps(input({ branchState: tracked(2, 2) }), () => rows, branchName);

			assert.strictEqual(jumps.incoming?.resolve(), undefined);

			rows = [
				{ sha: 'in-1', contexts: { flags: GitGraphRowContextFlags.Unpulled } },
				{ sha: 'out-1', contexts: { flags: GitGraphRowContextFlags.Unpublished } },
				{ sha: 'in-2', contexts: { flags: GitGraphRowContextFlags.Unpulled } },
				{ sha: 'out-2', contexts: { flags: GitGraphRowContextFlags.Unpublished } },
				{ sha: 'base' },
			];

			assert.strictEqual(jumps.incoming?.resolve(), 'in-2');
			assert.strictEqual(jumps.outgoing?.resolve(), 'out-2');
		});
	});
});
