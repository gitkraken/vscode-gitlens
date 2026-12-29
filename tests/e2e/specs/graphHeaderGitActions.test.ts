import { rm } from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import type { FrameLocator, Locator } from '@playwright/test';
import type { GitBranchReference } from '@gitlens/git/models/reference.js';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { widenSideBarForGraph } from '../graphHelpers.js';
import { MaxTimeout } from '../timeouts.js';

// KEEP: short folder names leave the header room for the Fetch and Force Push buttons
const repoFolders = {
	main: 'main',
	'feature-ahead': 'ahead',
	'feature-behind': 'behind',
	'feature-diverged': 'diverged',
} as const;
type Branch = keyof typeof repoFolders;

const createdDirs: string[] = [];

function fetchLink(webview: FrameLocator): Locator {
	return webview.locator('gl-git-actions-buttons a.icon-action--fetch');
}

function primaryAction(webview: FrameLocator, action: string): Locator {
	return webview.locator(`gl-git-actions-buttons .split[data-action="${action}"] .split__primary`);
}

async function createRepoOnBranch(parentDir: string, branch: Branch): Promise<GitFixture> {
	const git = new GitFixture(path.join(parentDir, repoFolders[branch]));
	await git.init();
	await git.commit('Second commit', 'a.txt', 'v2\n');
	// KEEP: an unresolvable URL; a fetchable remote could collapse the ahead/behind/diverged states
	await git.addRemote('origin', 'https://gitlens.test/never-fetched.git');
	if (branch !== 'main') {
		await git.checkout(branch, true);
	}
	return git;
}

async function openGraphOnBranch(vscode: VSCodeInstance, branch: Branch): Promise<FrameLocator> {
	await vscode.gitlens.executeCommand('gitlens.showGraphView', {
		ref: {
			refType: 'branch',
			name: branch,
			ref: branch,
			remote: false,
			repoPath: path.join(vscode.electron.workspacePath, repoFolders[branch]),
		} satisfies GitBranchReference,
	});
	await widenSideBarForGraph(vscode);
	const webview = await vscode.gitlens.graph.frame(MaxTimeout * 3);
	await expect(webview.locator('gl-location-capsule button.branch')).toHaveAccessibleName(`Focus on ${branch}`, {
		timeout: MaxTimeout * 3,
	});
	return webview;
}

async function openActionsMenu(webview: FrameLocator): Promise<Locator> {
	await webview.locator('gl-git-actions-buttons .split__more').click({ timeout: MaxTimeout });
	const menu = webview.locator('gl-git-actions-menu');
	await expect(menu).toBeVisible({ timeout: MaxTimeout });
	return menu;
}

const test = base.extend<object, { removeCreatedDirs: void }>({
	removeCreatedDirs: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright fixtures declare their dependencies by destructuring
		async ({}, use) => {
			await use();
			for (const dir of createdDirs.splice(0)) {
				await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch((ex: unknown) => {
					console.warn(`[e2e] could not remove the test repositories ${dir}: ${String(ex)}`);
				});
			}
		},
		// KEEP: auto worker fixtures are torn down after `vscode`, so the folders are removed once the editor has exited
		{ scope: 'worker', auto: true },
	],
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			// KEEP: pinned off so the actions menu renders the auto-fetch toggle, not the VS Code Git info row
			userSettings: { 'git.autofetch': false },
			setup: async () => {
				// KEEP: every repository is ready before the editor launches; don't change them in the tests
				const parentDir = await createTmpDir();
				createdDirs.push(parentDir);

				await createRepoOnBranch(parentDir, 'main');

				const ahead = await createRepoOnBranch(parentDir, 'feature-ahead');
				await ahead.commit('Ahead commit', 'ahead.txt', 'x\n');
				await ahead.createRemoteBranch('origin', 'feature-ahead', 'HEAD~1');
				await ahead.setUpstream('feature-ahead', 'origin/feature-ahead');

				const behind = await createRepoOnBranch(parentDir, 'feature-behind');
				await behind.commit('Behind commit', 'behind.txt', 'y\n');
				await behind.createRemoteBranch('origin', 'feature-behind', 'HEAD');
				await behind.reset('HEAD~1');
				await behind.setUpstream('feature-behind', 'origin/feature-behind');

				const diverged = await createRepoOnBranch(parentDir, 'feature-diverged');
				await diverged.commit('Remote-only commit', 'remote.txt', 'r\n');
				await diverged.createRemoteBranch('origin', 'feature-diverged', 'HEAD');
				await diverged.reset('HEAD~1');
				await diverged.commit('Local-only commit', 'local.txt', 'l\n');
				await diverged.setUpstream('feature-diverged', 'origin/feature-diverged');

				return parentDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe('Graph — Header git-action buttons', () => {
	test.describe.configure({ mode: 'default' });

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('Fetch icon is wired to the fetch command', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6 /* Paid */, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');

		const fetch = fetchLink(webview);
		await expect(fetch).toBeVisible({ timeout: MaxTimeout });
		await expect(fetch).toHaveAttribute('href', /command:gitlens\.fetch/, { timeout: MaxTimeout });
	});

	test('Publish Branch button is shown (and wired) for an unpublished branch', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');

		const publish = primaryAction(webview, 'publish-branch');
		await expect(publish).toBeVisible({ timeout: MaxTimeout });
		await expect(publish).toHaveAttribute('href', /command:gitlens\.publishBranch/, { timeout: MaxTimeout });

		await expect(
			webview.locator('gl-git-actions-buttons .split:is([data-action="pull"], [data-action="push"])'),
		).toHaveCount(0, { timeout: MaxTimeout });
	});

	test('Push button is shown (and wired) when the branch is ahead', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-ahead');

		const push = primaryAction(webview, 'push');
		await expect(push).toBeVisible({ timeout: MaxTimeout });
		await expect(push).toHaveAttribute('href', /command:gitlens\.graph\.push\b/, { timeout: MaxTimeout });

		await expect(webview.locator('gl-git-actions-buttons .split[data-action="pull"]')).toHaveCount(0, {
			timeout: MaxTimeout,
		});
		await expect(webview.locator('gl-git-actions-buttons a.icon-action--force-push')).toHaveCount(0, {
			timeout: MaxTimeout,
		});
		await expect(webview.locator('gl-git-actions-buttons .split[data-action="publish-branch"]')).toHaveCount(0, {
			timeout: MaxTimeout,
		});
	});

	test('Pull button is shown (and wired) when the branch is behind', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-behind');

		const pull = primaryAction(webview, 'pull');
		await expect(pull).toBeVisible({ timeout: MaxTimeout });
		await expect(pull).toHaveAttribute('href', /command:gitlens\.graph\.pull/, { timeout: MaxTimeout });

		await expect(webview.locator('gl-git-actions-buttons .split.split--diverged')).toHaveCount(0, {
			timeout: MaxTimeout,
		});
		await expect(webview.locator('gl-git-actions-buttons a.icon-action--force-push')).toHaveCount(0, {
			timeout: MaxTimeout,
		});
	});

	test('Force Push button is shown (and wired) when the branch has diverged', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'feature-diverged');

		const pull = primaryAction(webview, 'pull');
		await expect(pull).toBeVisible({ timeout: MaxTimeout });
		await expect(pull).toHaveAttribute('href', /command:gitlens\.graph\.pull/, { timeout: MaxTimeout });
		await expect(webview.locator('gl-git-actions-buttons .split.split--diverged')).toHaveCount(1, {
			timeout: MaxTimeout,
		});
		const forcePush = webview.locator('gl-git-actions-buttons a.icon-action--force-push');
		await expect(forcePush).toBeVisible({ timeout: MaxTimeout });
		await expect(forcePush).toHaveAttribute('href', /command:gitlens\.graph\.pushWithForce/, {
			timeout: MaxTimeout,
		});
	});

	test('Actions menu exposes the auto-fetch settings gear wired to Git settings', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');
		const menu = await openActionsMenu(webview);

		const gear = menu.locator('gl-button[aria-label="Open Git Auto-fetch Settings"]');
		await expect(gear).toBeVisible({ timeout: MaxTimeout });
		await expect(gear).toHaveAttribute('href', /command:workbench\.action\.openSettings/, { timeout: MaxTimeout });
	});

	test('Actions menu surfaces the auto-fetch toggle', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });

		const webview = await openGraphOnBranch(vscode, 'main');
		const menu = await openActionsMenu(webview);

		const toggle = menu.locator('gl-checkbox');
		await expect(toggle).toBeVisible({ timeout: MaxTimeout });
		await expect(toggle).toContainText('Auto-fetch', { timeout: MaxTimeout });
	});
});
