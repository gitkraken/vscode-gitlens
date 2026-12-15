import * as assert from 'assert';
import { GitBranch } from '@gitlens/git/models/branch.js';
import type { StoredGraphColumn, StoredGraphExcludedRef, StoredGraphState } from '../../../../constants.storage.js';
import {
	buildBranchContextSuffix,
	createDefaultLayoutSnapshot,
	formatShortcutOverrideWarnings,
	getDefaultLayoutSeeds,
	getExcludedRefName,
	isRepoHostingIntegrationConnected,
	stripRefsMetadataTypes,
} from '../graphWebview.utils.js';
import type { GraphRefMetadata } from '../protocol.js';

suite('graphWebview.utils — getExcludedRefName', () => {
	function ref(
		o: Partial<StoredGraphExcludedRef> & Pick<StoredGraphExcludedRef, 'type' | 'name'>,
	): StoredGraphExcludedRef {
		return { id: 'id', ...o };
	}

	test('resolves a local branch', () => {
		assert.strictEqual(getExcludedRefName(ref({ type: 'head', name: 'feature/x' })), 'refs/heads/feature/x');
	});

	test('resolves a tag', () => {
		assert.strictEqual(getExcludedRefName(ref({ type: 'tag', name: 'v17.4.0' })), 'refs/tags/v17.4.0');
	});

	test('resolves a remote branch from its owner and unprefixed name', () => {
		assert.strictEqual(
			getExcludedRefName(ref({ type: 'remote', owner: 'origin', name: 'feature/x' })),
			'refs/remotes/origin/feature/x',
		);
	});

	test('a remote-wide hide has no refname of its own', () => {
		// `*` is validated against the remote list instead — there is no `refs/remotes/origin/*` to look up.
		assert.strictEqual(getExcludedRefName(ref({ type: 'remote', owner: 'origin', name: '*' })), undefined);
	});

	test('a remote entry with no owner is unresolvable, so callers keep it', () => {
		assert.strictEqual(getExcludedRefName(ref({ type: 'remote', name: 'main' })), undefined);
	});
});

suite('graphWebview.utils — isRepoHostingIntegrationConnected', () => {
	const repoPath = '/home/user/repo';
	const repoUri = 'file:///home/user/repo';

	test('false when the context is undefined (no connected repos)', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected(undefined, repoPath), false);
	});

	test('false when the connected set is empty', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected([], repoPath), false);
	});

	test('false when repoPath is undefined', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected([repoPath], undefined), false);
	});

	test('true when the repo path is in the set', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected([repoUri, repoPath], repoPath), true);
	});

	test('false when only OTHER repos are connected', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected(['file:///other', '/home/user/other'], repoPath), false);
	});

	// The core of the flicker fix: the context re-publishes a freshly-allocated array on every
	// updateContext(), so the identity differs every time — but the MEMBERSHIP this helper computes is
	// stable across those re-publishes, so a caller comparing successive results skips the no-op resets.
	test('membership is stable across freshly-allocated identical arrays', () => {
		const first = [repoUri, repoPath];
		const second = [repoUri, repoPath]; // same content, different reference (as updateContext produces)
		assert.notStrictEqual(first, second);
		assert.strictEqual(
			isRepoHostingIntegrationConnected(first, repoPath),
			isRepoHostingIntegrationConnected(second, repoPath),
		);
	});

	// A real flip (connect → disconnect) DOES change the computed membership, so the caller still resets.
	test('membership flips when the repo genuinely connects or disconnects', () => {
		assert.strictEqual(isRepoHostingIntegrationConnected(undefined, repoPath), false);
		assert.strictEqual(isRepoHostingIntegrationConnected([repoPath], repoPath), true);
		assert.strictEqual(isRepoHostingIntegrationConnected([], repoPath), false);
	});
});

suite('graphWebview.utils — stripRefsMetadataTypes', () => {
	const upstream = { name: 'main', owner: 'origin', ahead: 3, behind: 1 };
	const pr = [{ hostingServiceType: 'github' as const, id: 42, title: 'PR' }];
	const issue = [{ issueTrackerType: 'github' as const, displayId: '9', id: '9', title: 'Issue' }];

	test('drops the requested types while preserving upstream (hosting flip: pullRequest + issue)', () => {
		const map = new Map<string, GraphRefMetadata>([['a', { upstream: upstream, pullRequest: pr, issue: issue }]]);

		const result = stripRefsMetadataTypes(map, ['pullRequest', 'issue']);

		assert.deepStrictEqual(result.get('a'), { upstream: upstream });
		// Upstream survives by reference — integration flips never touch local-git ahead/behind.
		assert.strictEqual(result.get('a')?.upstream, upstream);
	});

	test('drops only issue on an issue-integration flip (pullRequest + upstream survive)', () => {
		const map = new Map<string, GraphRefMetadata>([['a', { upstream: upstream, pullRequest: pr, issue: issue }]]);

		const result = stripRefsMetadataTypes(map, ['issue']);

		assert.deepStrictEqual(result.get('a'), { upstream: upstream, pullRequest: pr });
	});

	test('re-creates a fresh entry object (copy-on-write) — never mutates the input entry', () => {
		const entry = { upstream: upstream, pullRequest: pr };
		const map = new Map<string, GraphRefMetadata>([['a', entry]]);

		const result = stripRefsMetadataTypes(map, ['pullRequest']);

		assert.notStrictEqual(result.get('a'), entry, 'a changed entry is a new object reference');
		assert.deepStrictEqual(entry, { upstream: upstream, pullRequest: pr }, 'the input entry is untouched');
	});

	test('keeps the SAME reference for entries with no dropped type present', () => {
		const entry = { upstream: upstream };
		const map = new Map<string, GraphRefMetadata>([['a', entry]]);

		const result = stripRefsMetadataTypes(map, ['pullRequest', 'issue']);

		assert.strictEqual(result.get('a'), entry, 'unchanged entries keep their reference');
	});

	test('keeps null entries as-is', () => {
		const map = new Map<string, GraphRefMetadata>([['a', null]]);

		const result = stripRefsMetadataTypes(map, ['pullRequest', 'issue']);

		assert.strictEqual(result.get('a'), null);
	});

	test('drops a present-but-null enrichment key so it re-resolves after the flip', () => {
		// `pullRequest: null` means "resolved to no PR under the old integration"; dropping the KEY forces the
		// webview to re-request it (a null value would otherwise be treated as already-resolved).
		const map = new Map<string, GraphRefMetadata>([['a', { upstream: upstream, pullRequest: null }]]);

		const result = stripRefsMetadataTypes(map, ['pullRequest']);

		assert.deepStrictEqual(result.get('a'), { upstream: upstream });
		assert.strictEqual('pullRequest' in result.get('a')!, false, 'the key is absent, not merely null');
	});
});

suite('graphWebview.utils — default layout snapshot/seed helpers', () => {
	const columns: Record<string, StoredGraphColumn> = {
		author: { isHidden: true },
		message: { width: 400, order: 2 },
	};
	const panels: NonNullable<StoredGraphState['panels']> = {
		minimap: { visible: false },
		sidebar: { visible: true, position: 300 },
	};

	test('createDefaultLayoutSnapshot captures columns and panels verbatim', () => {
		const snapshot = createDefaultLayoutSnapshot(columns, { panels: panels });
		assert.deepStrictEqual(snapshot, { columns: columns, panels: panels });
	});

	test('createDefaultLayoutSnapshot strips a leaked details.maximized key', () => {
		// `maximized` was dropped from the persisted shape but may linger in old mementos.
		const leakedDetails = { visible: true, maximized: true };
		const state: StoredGraphState = {
			panels: { details: leakedDetails },
		};
		const snapshot = createDefaultLayoutSnapshot(undefined, state);
		assert.deepStrictEqual(snapshot.panels?.details, { visible: true });
	});

	test('createDefaultLayoutSnapshot of an untouched workspace is empty', () => {
		assert.deepStrictEqual(createDefaultLayoutSnapshot(undefined, undefined), {});
	});

	test('getDefaultLayoutSeeds seeds both when the workspace has neither', () => {
		const seeds = getDefaultLayoutSeeds({ columns: columns, panels: panels }, undefined, undefined);
		assert.deepStrictEqual(seeds.columns, columns);
		assert.deepStrictEqual(seeds.state, { panels: panels });
	});

	test('getDefaultLayoutSeeds never overwrites existing workspace columns', () => {
		const seeds = getDefaultLayoutSeeds({ columns: columns, panels: panels }, { sha: {} }, undefined);
		assert.strictEqual(seeds.columns, undefined);
		assert.deepStrictEqual(seeds.state, { panels: panels });
	});

	test('getDefaultLayoutSeeds preserves other graph:state fields when filling panels', () => {
		const existing: StoredGraphState = { visualizationMode: 'timeline' };
		const seeds = getDefaultLayoutSeeds({ panels: panels }, { sha: {} }, existing);
		assert.deepStrictEqual(seeds.state, { visualizationMode: 'timeline', panels: panels });
	});

	test('getDefaultLayoutSeeds never overwrites existing workspace panels', () => {
		const existing: StoredGraphState = { panels: { minimap: { visible: true } } };
		const seeds = getDefaultLayoutSeeds({ columns: columns, panels: panels }, undefined, existing);
		assert.deepStrictEqual(seeds.columns, columns);
		assert.strictEqual(seeds.state, undefined);
	});

	test('getDefaultLayoutSeeds with no saved layout seeds nothing', () => {
		assert.deepStrictEqual(getDefaultLayoutSeeds(undefined, undefined, undefined), {});
	});
});

suite('graphWebview.utils — formatShortcutOverrideWarnings', () => {
	test('formats one approved line per bad entry', () => {
		assert.deepStrictEqual(
			formatShortcutOverrideWarnings({
				'panels.toggleMinimap': 'alt+Bogus',
				'panels.toggleDetails': 'alt+KeyD',
				'panels.toggleSidebar': ['shift+?'],
				'panels.*': ['alt+KeyX'],
			}),
			[
				"[Graph Shortcuts] Ignored 'panels.toggleMinimap' in gitlens.graph.shortcuts.overrides: 'alt+Bogus' has an unknown key 'Bogus'; the default shortcut is kept",
				"[Graph Shortcuts] Ignored 'panels.toggleSidebar' in gitlens.graph.shortcuts.overrides: 'shift+?' combines shift with a single character (use '?' alone); the default shortcut is kept",
				"[Graph Shortcuts] Ignored 'panels.*' in gitlens.graph.shortcuts.overrides: a wildcard can only be false (disable), not a key combination; the default shortcuts are kept",
			],
		);
		assert.deepStrictEqual(formatShortcutOverrideWarnings({ 'panels.toggleMinimap': 'hyper+KeyS' }), [
			"[Graph Shortcuts] Ignored 'panels.toggleMinimap' in gitlens.graph.shortcuts.overrides: 'hyper+KeyS' has an unknown modifier 'hyper'; the default shortcut is kept",
		]);
		assert.deepStrictEqual(formatShortcutOverrideWarnings({ 'panels.toggleMinimap': 42 }), [
			"[Graph Shortcuts] Ignored 'panels.toggleMinimap' in gitlens.graph.shortcuts.overrides: expected a key combination, a list of them, or false, but got 42; the default shortcut is kept",
		]);
	});

	test('yields nothing for a valid map', () => {
		assert.deepStrictEqual(
			formatShortcutOverrideWarnings({ 'panels.toggleMinimap': 'alt+KeyM', 'panels.*': false, '*': [] }),
			[],
		);
	});
});

suite('graphWebview.utils — buildBranchContextSuffix', () => {
	test('marks a starred local branch with +starred', () => {
		const branch = new GitBranch('/r', 'refs/heads/feature', false, undefined, { disposition: 'starred' });
		assert.strictEqual(buildBranchContextSuffix(branch, { isCheckedOut: false }), 'gitlens:branch+starred');
	});

	test('marks a starred remote branch with +starred', () => {
		const branch = new GitBranch('/r', 'refs/remotes/origin/feature', false, undefined, { disposition: 'starred' });
		assert.strictEqual(buildBranchContextSuffix(branch, { isCheckedOut: false }), 'gitlens:branch+remote+starred');
	});

	test('omits +starred for an unstarred or archived branch', () => {
		const plain = new GitBranch('/r', 'refs/heads/feature', false, undefined, undefined);
		const archived = new GitBranch('/r', 'refs/heads/old', false, undefined, { disposition: 'archived' });
		assert.strictEqual(buildBranchContextSuffix(plain, { isCheckedOut: false }), 'gitlens:branch');
		assert.strictEqual(buildBranchContextSuffix(archived, { isCheckedOut: false }), 'gitlens:branch');
	});

	test('places +starred after +checkedout and before +pinned, as the graph pills do', () => {
		const branch = new GitBranch('/r', 'refs/heads/main', true, undefined, { disposition: 'starred' });
		assert.strictEqual(
			buildBranchContextSuffix(branch, { isCheckedOut: false, pinnedRefId: branch.id, hasRemotes: true }),
			'gitlens:branch+current+checkedout+starred+pinned+remotes',
		);
	});
});
