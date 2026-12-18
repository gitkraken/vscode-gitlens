/**
 * Tree View E2E Tests
 *
 * Verifies the tree-view component (gl-tree-view) correctly renders
 * and updates when the model changes — particularly that the virtualizer reuses
 * DOM nodes via keyFunction without requiring full recreation, preserving scroll
 * position and focus state across model transitions.
 */
import * as process from 'node:process';
import type { FrameLocator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture, requirePrecondition } from '../baseTest.js';
import {
	dismissCommitHover,
	ensureGraphDetailsPanelOpen,
	graphDetailsRegion,
	scrollDetailsToFileTree,
	waitForGraphRowsRendered,
	widenSideBarForGraph,
} from '../graphHelpers.js';
import { DefaultTimeout, MaxTimeout } from '../timeouts.js';

// Build a repo with enough commits and files to exercise the tree thoroughly
const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();

				// Commit 1: single file
				await git.commit('Add greeting module', 'greeting.ts', 'export function greet() { return "hello"; }');

				// Commit 2: different single file
				await git.commit(
					'Add math module',
					'math.ts',
					'export function add(a: number, b: number) { return a + b; }',
				);

				// Commit 3: single file
				await git.commit('Add utils and helpers', 'utils.ts', 'export function noop() {}');

				// Leave uncommitted file for WIP
				await git.createFile('wip-file.txt', 'work in progress');

				await git.addRemote('origin', 'https://example.com/test/test-repo.git');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe.configure({ mode: 'serial' });

async function openGraphWithPro(vscode: VSCodeInstance): Promise<{
	graphWebview: FrameLocator;
	dispose: () => Promise<void>;
}> {
	const sim = await vscode.gitlens.startSubscriptionSimulation({
		state: 6 /* SubscriptionState.Paid */,
		planId: 'pro',
		dismissOnboarding: true,
	});

	// Widen the side bar so the details panel has room for tree items — at the side bar's default
	// ~300px it renders the tree container but no items (see widenSideBarForGraph)
	await widenSideBarForGraph(vscode);

	await vscode.gitlens.showCommitGraphView();

	const graphWebview = await vscode.gitlens.getGitLensWebview('Graph', 'webviewView', 30000);
	expect(graphWebview).not.toBeNull();

	await expect(graphWebview!.getByRole('tree', { name: 'Commit graph' })).toBeVisible({ timeout: 30000 });
	await waitForGraphRowsRendered(graphWebview!);
	// Let the initial auto-selected-commit details render first: opening the details panel reflows the
	// virtualized grid, and clicking a row mid-reflow races that layout pass (the row reports "not
	// stable" and the grid intercepts the click) on slower fork webviews. Waiting here settles the grid.
	await waitForDetailsLoaded(graphWebview!);

	return {
		graphWebview: graphWebview!,
		// Awaits the real teardown: the sync disposer drops its promise, which let the next test start
		// while the simulated subscription was still being torn down.
		dispose: async () => {
			await sim[Symbol.asyncDispose]();
		},
	};
}

async function reopenGraph(vscode: VSCodeInstance): Promise<FrameLocator> {
	await vscode.gitlens.showCommitGraphView();
	await widenSideBarForGraph(vscode);
	const graphWebview = await vscode.gitlens.getGitLensWebview('Graph', 'webviewView', 30000);
	expect(graphWebview).not.toBeNull();
	await expect(graphWebview!.getByRole('tree', { name: 'Commit graph' })).toBeVisible({ timeout: 30000 });
	await waitForGraphRowsRendered(graphWebview!);
	// Settle the grid before the next test clicks a row (see openGraphWithPro).
	await waitForDetailsLoaded(graphWebview!);
	return graphWebview!;
}

async function selectCommitByMessage(graphWebview: FrameLocator, messageText: string): Promise<void> {
	// New Lit engine: each commit is a role="treeitem" row whose accessible name embeds the message
	// (e.g. "Commit f5b4898, by You, 7s, Add greeting module"). Match by that name (substring) and
	// filter to the visible instance so we skip recycled/off-screen rows the virtualizer keeps mounted.
	// Scope to the graph tree so we don't match a details-panel file-tree treeitem (the details
	// `gl-tree-view` also exposes role="treeitem").
	const row = graphWebview
		.getByRole('tree', { name: 'Commit graph' })
		.getByRole('treeitem', { name: messageText })
		.filter({ visible: true })
		.first();
	// A specific commit's row can take longer than the 10s MaxTimeout to paint on a heavily-contended
	// CI runner (the virtualizer fills rows progressively; the oldest commit sits at the bottom), so
	// give the row-paint the same 30s budget as waitForGraphRowsRendered rather than racing it.
	await expect(row).toBeVisible({ timeout: 30000 });
	// Before the forced click: `force` skips the hit-target check, so a commit hover card left open over
	// this row swallows the click silently — no interception error, no selection change, and the panel then
	// reads as stale when it is simply still showing the commit that is actually selected.
	await dismissCommitHover(graphWebview);
	// On slower fork webviews (Positron) the virtualized row can stay perpetually "not stable" within
	// the actionability window, so a plain click times out. Force the click at the confirmed-visible
	// row's coordinates (the engine handles selection exactly as a real click would); if the row
	// genuinely moved, the wrong commit is selected and the downstream assertion fails — so this can't
	// turn into a false pass.
	await row.click({ force: true });
	// And again afterwards, as the graph-details specs do. Dismissing arms the card's 750ms quick-show
	// window, so the click's own pointer move re-opens it with no dwell at all — leaving it up for whatever
	// runs next, which is the state this call exists to avoid.
	await dismissCommitHover(graphWebview);
}

async function waitForDetailsLoaded(graphWebview: FrameLocator): Promise<void> {
	// The panel starts CLOSED — `graph-app` reads `graphState.details?.visible ?? false`, and the graph
	// header labels its toggle `Show Details Panel` on a fresh profile — so the details region is mounted
	// with content but has no visible box, and waiting for it to appear on its own can only time out.
	// Expand it first (the shared helper retries the toggle, which the header can replace mid-reconcile),
	// which then gates on the same region this function used to wait for.
	await ensureGraphDetailsPanelOpen(graphWebview, 30000);
}

async function waitForTreeItems(graphWebview: FrameLocator): Promise<void> {
	const treeItem = graphWebview.locator('gl-tree-view gl-tree-item').first();
	// Scroll and assert TOGETHER, because one scroll isn't durable. The file tree is virtualized, so
	// below the fold it has no rows in the DOM to wait for at all (see `scrollDetailsToFileTree`) — and
	// `.details-content` is reused across selection changes, so a scroll taken while the previous
	// selection's (shorter) content was still mounted gets clamped when the taller content swaps in,
	// putting the tree back below the fold. `waitForDetailsLoaded` can't close that window: it accepts
	// any of the three panels, so it is already satisfied by the outgoing one.
	//
	// The details-panel file tree paints after the commit is selected and its details load; on a
	// contended fork webview (Positron) that file-list paint can outlast the 10s MaxTimeout, so keep the
	// same 30s budget the graph-readiness gates in this file use rather than racing it at 15s.
	await expect(async () => {
		await scrollDetailsToFileTree(graphWebview, MaxTimeout);
		await expect(treeItem).toBeVisible({ timeout: DefaultTimeout });
	}).toPass({ timeout: 30000 });
}

// ============================================================================
// Tree Rendering After Model Change
// ============================================================================

test.describe('Tree View - Model Updates', () => {
	test.describe.configure({ mode: 'serial' });

	let graphWebview: FrameLocator;
	let dispose: (() => Promise<void>) | undefined;

	test.beforeAll(async ({ vscode }) => {
		const result = await openGraphWithPro(vscode);
		graphWebview = result.graphWebview;
		dispose = result.dispose;
	});

	test.afterAll(async () => {
		await dispose?.();
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
		graphWebview = await reopenGraph(vscode);
	});

	test('should render tree items for a selected commit', async () => {
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Should show the file from this commit
		const treeItems = graphWebview.locator('gl-tree-view gl-tree-item');
		await expect(treeItems.first()).toBeVisible({ timeout: MaxTimeout });
	});

	test('should update tree items when switching commits', async () => {
		// Select first commit
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Verify first commit shows greeting.ts
		const greetingItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'greeting.ts' });
		await expect(greetingItem.first()).toBeVisible({ timeout: MaxTimeout });

		// Switch to second commit
		await selectCommitByMessage(graphWebview, 'Add math module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Verify second commit shows math.ts, not greeting.ts (no stale items)
		const mathItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'math.ts' });
		await expect(mathItem.first()).toBeVisible({ timeout: MaxTimeout });

		// greeting.ts should no longer be visible
		await expect(greetingItem.first()).not.toBeVisible({ timeout: MaxTimeout });
	});

	test('should handle rapid commit switching without stale items', async () => {
		// Rapidly switch between commits
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);

		await selectCommitByMessage(graphWebview, 'Add math module');
		await waitForDetailsLoaded(graphWebview);

		await selectCommitByMessage(graphWebview, 'Add utils and helpers');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Final commit should show utils.ts
		const utilsItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'utils.ts' });
		await expect(utilsItem.first()).toBeVisible({ timeout: MaxTimeout });

		// Previous commits' files should not be visible
		const greetingItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'greeting.ts' });
		await expect(greetingItem.first()).not.toBeVisible({ timeout: MaxTimeout });
	});

	test('should switch back to a previously viewed commit correctly', async () => {
		// View greeting commit
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		const greetingItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'greeting.ts' });
		await expect(greetingItem.first()).toBeVisible({ timeout: MaxTimeout });

		// Switch to math commit
		await selectCommitByMessage(graphWebview, 'Add math module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Switch back to greeting commit
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// greeting.ts should be visible again
		await expect(greetingItem.first()).toBeVisible({ timeout: MaxTimeout });

		// math.ts should not be visible
		const mathItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'math.ts' });
		await expect(mathItem.first()).not.toBeVisible({ timeout: MaxTimeout });
	});

	test('should render tree items after switching from WIP to commit', async () => {
		const wipButton = graphWebview.locator('gl-location-capsule button.changes').first();
		const hasWip = await wipButton.waitFor({ state: 'visible', timeout: MaxTimeout }).then(
			() => true,
			() => false,
		);
		requirePrecondition(hasWip, 'The graph details show no working changes button');

		await wipButton.click();

		await expect(graphDetailsRegion(graphWebview, 'wip')).toBeVisible({ timeout: 15000 });

		// Now switch to a regular commit
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		// Tree should show the commit's file, not WIP files
		const greetingItem = graphWebview.locator('gl-tree-view gl-tree-item').filter({ hasText: 'greeting.ts' });
		await expect(greetingItem.first()).toBeVisible({ timeout: MaxTimeout });
	});

	test('should break default file tooltips at any character without changing externally anchored tooltips', async () => {
		await selectCommitByMessage(graphWebview, 'Add greeting module');
		await waitForDetailsLoaded(graphWebview);
		await waitForTreeItems(graphWebview);

		const fileTree = graphWebview.locator('gl-details-commit-panel gl-file-tree-pane gl-tree-view').first();
		const fileItem = fileTree.getByRole('treeitem').filter({ hasText: 'greeting.ts' }).first();
		await fileItem.hover();

		const tooltip = fileTree.locator('gl-popover.hover-popover .hover-content');
		await expect(tooltip).toBeVisible({ timeout: DefaultTimeout });
		await expect(tooltip).toHaveCSS('word-break', 'break-all');

		await fileTree.evaluate(element => {
			(element as HTMLElement & { tooltipAnchorRight: boolean }).tooltipAnchorRight = true;
		});
		await expect(tooltip).toHaveCSS('word-break', 'normal');
		await expect(tooltip).toHaveCSS('overflow-wrap', 'anywhere');
	});
});
