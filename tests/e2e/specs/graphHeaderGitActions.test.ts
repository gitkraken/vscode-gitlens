import * as process from 'node:process';
import type { FrameLocator, Locator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { widenSideBarForGraph } from '../graphHelpers.js';
import { MaxTimeout } from '../timeouts.js';

let git: GitFixture;

function launchpadButton(webview: FrameLocator): Locator {
	return webview.locator('gl-graph-launchpad-indicator button.action-button[aria-label^="Launchpad"]').first();
}

function fetchLink(webview: FrameLocator): Locator {
	return webview.locator('gl-git-actions-buttons a.icon-action--fetch').first();
}

function primaryAction(webview: FrameLocator, action: string): Locator {
	return webview.locator(`gl-git-actions-buttons .split[data-action="${action}"] .split__primary`).first();
}

async function openGraph(vscode: VSCodeInstance): Promise<FrameLocator> {
	await vscode.gitlens.showCommitGraphView();
	// Give the header room so its action buttons aren't at the mercy
	// of the ~300px default side-bar width
	await widenSideBarForGraph(vscode);
	const webview = await vscode.gitlens.commitGraphViewWebview;
	expect(webview).not.toBeNull();
	await expect.poll(() => launchpadButton(webview!).count(), { timeout: 30000 }).toBeGreaterThan(0);
	return webview!;
}

/** Check out a branch on the shared fixture repo, then open the graph showing that branch. */
async function openGraphOnBranch(vscode: VSCodeInstance, branch: string): Promise<FrameLocator> {
	await git.checkout(branch);
	const webview = await openGraph(vscode);
	// The graph can retain its webview across open/close, so an external `git checkout` may not be
	// reflected yet. Force a fresh state push (as graphHeader.test.ts does after its git mutation),
	// then gate readiness on the header's current-branch label showing the target branch — this binds
	// every presence/absence assertion below to the correct branch state rather than a lagging prior
	// one (the Fetch button is branch-independent, so it can't serve as that gate).
	await vscode.gitlens.executeCommand('gitlens.views.graph.refresh');
	await expect(webview.locator('gl-location-capsule button.branch').first()).toContainText(branch, {
		timeout: 30000,
	});
	return webview;
}

async function openActionsMenu(webview: FrameLocator): Promise<void> {
	await webview.locator('gl-git-actions-buttons .split__more').first().click();
	await expect(
		webview.locator('gl-git-actions-menu gl-button[aria-label="Open Git Auto-fetch Settings"]').first(),
	).toBeVisible({ timeout: MaxTimeout });
}

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			// KEEP: pinned off so the actions menu renders the auto-fetch toggle, not the VS Code Git info row
			userSettings: { 'git.autofetch': false },
			setup: async () => {
				const repoDir = await createTmpDir();
				git = new GitFixture(repoDir);
				await git.init(); // Initial commit
				await git.commit('Second commit', 'a.txt', 'v2\n'); // main tip (no upstream → Publish)

				// A bogus, unresolvable remote URL so the upstream config is well-formed. It must never be
				// fetchable: a self-referential (fetchable) URL could — if autofetch were ever enabled —
				// be pulled and silently collapse the ahead/behind/diverged states this spec builds.
				await git.addRemote('origin', 'https://gitlens.test/never-fetched.git');

				// Ahead: one local commit past the upstream ref.
				await git.checkout('feature-ahead', true);
				await git.commit('Ahead commit', 'ahead.txt', 'x\n');
				await git.createRemoteBranch('origin', 'feature-ahead', 'HEAD~1');
				await git.setUpstream('feature-ahead', 'origin/feature-ahead');

				// Behind: upstream ref one commit past the local tip.
				await git.checkout('main');
				await git.checkout('feature-behind', true);
				await git.commit('Behind commit', 'behind.txt', 'y\n');
				await git.createRemoteBranch('origin', 'feature-behind', 'HEAD');
				await git.reset('HEAD~1');
				await git.setUpstream('feature-behind', 'origin/feature-behind');

				// Diverged: upstream has a commit the local tip doesn't, and vice-versa (1 ahead, 1 behind).
				await git.checkout('main');
				await git.checkout('feature-diverged', true);
				await git.commit('Remote-only commit', 'remote.txt', 'r\n');
				await git.createRemoteBranch('origin', 'feature-diverged', 'HEAD');
				await git.reset('HEAD~1');
				await git.commit('Local-only commit', 'local.txt', 'l\n');
				await git.setUpstream('feature-diverged', 'origin/feature-diverged');

				// Deterministic starting branch: main (no upstream → Publish + Fetch).
				await git.checkout('main');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe('Graph — Header git-action buttons', () => {
	test.describe.configure({ mode: 'serial' });

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('Fetch icon is wired to the fetch command', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6 /* Paid */, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');

		const fetch = fetchLink(webview);
		await expect(fetch).toBeVisible({ timeout: MaxTimeout });
		await expect(fetch).toHaveAttribute('href', /command:gitlens\.fetch/);
	});

	test('Publish Branch button is shown (and wired) for an unpublished branch', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		// main has no upstream → unpublished.
		const webview = await openGraphOnBranch(vscode, 'main');

		const publish = primaryAction(webview, 'publish-branch');
		await expect(publish).toBeVisible({ timeout: MaxTimeout });
		await expect(publish).toHaveAttribute('href', /command:gitlens\.publishBranch/);

		await expect(
			webview.locator('gl-git-actions-buttons .split:is([data-action="pull"], [data-action="push"])'),
		).toHaveCount(0);
	});

	test('Push button is shown (and wired) when the branch is ahead', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-ahead');

		const push = primaryAction(webview, 'push');
		await expect(push).toBeVisible({ timeout: MaxTimeout });
		await expect(push).toHaveAttribute('href', /command:gitlens\.graph\.push/);

		await expect(webview.locator('gl-git-actions-buttons .split[data-action="pull"]')).toHaveCount(0);
		await expect(webview.locator('gl-git-actions-buttons a.icon-action--force-push')).toHaveCount(0);
		await expect(webview.locator('gl-git-actions-buttons .split[data-action="publish-branch"]')).toHaveCount(0);
	});

	test('Pull button is shown (and wired) when the branch is behind', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-behind');

		const pull = primaryAction(webview, 'pull');
		await expect(pull).toBeVisible({ timeout: MaxTimeout });
		await expect(pull).toHaveAttribute('href', /command:gitlens\.graph\.pull/);

		await expect(webview.locator('gl-git-actions-buttons .split.split--diverged')).toHaveCount(0);
		await expect(webview.locator('gl-git-actions-buttons a.icon-action--force-push')).toHaveCount(0);
	});

	test('Force Push button is shown (and wired) when the branch has diverged', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-diverged');

		const pull = primaryAction(webview, 'pull');
		await expect(pull).toBeVisible({ timeout: MaxTimeout });
		await expect(pull).toHaveAttribute('href', /command:gitlens\.graph\.pull/);
		await expect(webview.locator('gl-git-actions-buttons .split.split--diverged')).toHaveCount(1);
		const forcePush = webview.locator('gl-git-actions-buttons a.icon-action--force-push').first();
		await expect(forcePush).toBeVisible({ timeout: MaxTimeout });
		await expect(forcePush).toHaveAttribute('href', /command:gitlens\.graph\.pushWithForce/);
	});

	test('Actions menu exposes the auto-fetch settings gear wired to Git settings', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');
		await openActionsMenu(webview);

		const gear = webview
			.locator('gl-git-actions-menu gl-button[aria-label="Open Git Auto-fetch Settings"]')
			.first();
		await expect(gear).toHaveAttribute('href', /command:workbench\.action\.openSettings/);
	});

	test('Actions menu surfaces the auto-fetch toggle', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');
		await openActionsMenu(webview);

		const toggle = webview.locator('gl-git-actions-menu gl-checkbox').first();
		await expect(toggle).toBeVisible({ timeout: MaxTimeout });
		await expect(toggle).toContainText('Auto-fetch');
	});
});
