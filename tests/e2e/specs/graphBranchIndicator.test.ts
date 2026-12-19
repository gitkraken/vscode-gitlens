/**
 * Graph — which branches contain a commit, and the branches-visibility filter across opens and reloads
 */
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import * as process from 'node:process';
import type { FrameLocator, Locator } from '@playwright/test';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { dismissCommitHover, ensureGraphDetailsPanelOpenAndAdopted, ensureGraphRowsRendered } from '../graphHelpers.js';
import { doubleClickWipRow, graphCommitRow, openGraph, reloadGraphWebview } from '../graphScopeHelpers.js';
import { MaxTimeout } from '../timeouts.js';

let worktreePath: string;

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();
				await git.commit('Shared base', 'base.txt', 'base\n');

				await git.checkout('topic', true);
				await git.commit('Topic only', 'topic.txt', 'topic\n');

				await git.checkout('main');
				await git.checkout('scratch', true);
				await git.commit('Tag only', 'tag.txt', 'tag\n');
				await git.tag('v9.9.9');
				await git.checkout('main');
				await git.deleteBranch('scratch');

				await git.checkout('scratch', true);
				await git.commit('Custom ref only', 'custom.txt', 'custom\n');
				const sha = await git.getSha();
				execFileSync('git', ['update-ref', 'refs/custom/keep', sha], { cwd: repoDir });
				await git.checkout('main');
				await git.deleteBranch('scratch');

				await git.commit('Main only', 'main.txt', 'main\n');

				worktreePath = path.join(await createTmpDir(), 'wt-feature');
				await git.branch('wt-feature');
				await git.worktree(worktreePath, 'wt-feature');
				await new GitFixture(worktreePath).commit('Worktree only', 'wt.txt', 'wt\n');
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

function indicator(webview: FrameLocator): Locator {
	return webview.locator(
		'gl-details-commit-panel .metadata-bar__branch-indicator, gl-details-commit-panel .metadata-bar__branch-unreachable',
	);
}

async function select(webview: FrameLocator, message: string): Promise<void> {
	await dismissCommitHover(webview);
	await graphCommitRow(webview, message).click();
	await dismissCommitHover(webview);
	await expect(webview.locator('gl-details-commit-panel').getByText(message).first()).toBeVisible({
		timeout: MaxTimeout,
	});
}

test.describe('Graph — containing branches and branches visibility', () => {
	test.describe.configure({ mode: 'serial' });

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.updateSetting('gitlens.graph.branchesVisibility', undefined);
		await vscode.gitlens.resetUI();
	});

	test('commit details name the branch or tag that contains the commit, and only an uncontained one is unreachable', async ({
		vscode,
	}) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });
		const webview = await openGraph(vscode);
		await ensureGraphDetailsPanelOpenAndAdopted(vscode, webview, MaxTimeout);

		for (const [message, expected] of [
			['Main only', 'main'],
			['Shared base', 'main'],
			['Topic only', 'topic'],
			['Tag only', 'v9.9.9'],
			['Custom ref only', 'Unreachable'],
		]) {
			await select(webview, message);
			await expect(indicator(webview), message).toContainText(expected);
		}
	});

	test('going back to a commit still identifies its branch', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });
		const webview = await openGraph(vscode);
		await ensureGraphDetailsPanelOpenAndAdopted(vscode, webview, MaxTimeout);

		await select(webview, 'Main only');
		await select(webview, 'Topic only');
		await webview
			.locator('gl-graph-details-panel')
			.evaluate(el => el.dispatchEvent(new CustomEvent('gl-nav-back')));

		await expect(webview.locator('gl-details-commit-panel').getByText('Main only').first()).toBeVisible();
		await expect(indicator(webview)).toBeVisible();
		await expect(indicator(webview)).not.toContainText('Unreachable');
		if (!(await indicator(webview).innerText()).includes('main')) {
			await indicator(webview).click();
		}
		await expect(indicator(webview)).toContainText('main');
	});

	for (const visibility of ['current', 'smart', 'favorited']) {
		test(`the ${visibility} filter applies on open and on every webview reload`, async ({ vscode }) => {
			await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });
			await vscode.gitlens.updateSetting('gitlens.graph.branchesVisibility', visibility);
			let webview = await openGraph(vscode);

			for (let i = 0; i < 4; i++) {
				if (i > 0) {
					webview = await reloadGraphWebview(vscode, webview);
					await ensureGraphRowsRendered(vscode, webview, 30000);
				}
				await expect(graphCommitRow(webview, 'Main only'), `load ${i}`).toBeVisible();
				await expect(graphCommitRow(webview, 'Topic only'), `load ${i}`).toHaveCount(0);
				await expect(graphCommitRow(webview, 'Shared base'), `load ${i}`).toHaveCount(
					visibility === 'favorited' ? 0 : 1,
				);
			}
		});
	}

	test('the current filter follows a worktree scope, and a webview reload keeps it', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({ state: 6, planId: 'pro' });
		let webview = await openGraph(vscode);
		await doubleClickWipRow(webview, worktreePath);
		await vscode.gitlens.updateSetting('gitlens.graph.branchesVisibility', 'current');

		for (let i = 0; i < 3; i++) {
			webview = await reloadGraphWebview(vscode, webview);
			await ensureGraphRowsRendered(vscode, webview, 30000);
			await expect(graphCommitRow(webview, 'Worktree only'), `load ${i}`).toBeVisible();
			await expect(graphCommitRow(webview, 'Shared base'), `load ${i}`).toBeVisible();
			await expect(graphCommitRow(webview, 'Topic only'), `load ${i}`).toHaveCount(0);
		}
	});
});
