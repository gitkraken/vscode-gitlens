import { existsSync } from 'node:fs';
import path from 'node:path';
import * as process from 'node:process';
import type { FrameLocator, Locator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture, requirePrecondition } from '../baseTest.js';
import { widenSideBarForGraph } from '../graphHelpers.js';
import { MaxTimeout } from '../timeouts.js';

const locale = 'he';
// KEEP: webviews mirror only for an RTL language GitLens has a catalog for, so there is nothing to test until one ships
const hasCatalog = existsSync(path.resolve(__dirname, '../../..', 'l10n', `bundle.l10n.${locale}.json`));

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			locale: locale,
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

async function findWebview(vscode: VSCodeInstance, rootSelector: string, label: string): Promise<FrameLocator> {
	const outerFrames = vscode.page.locator('iframe.webview[src*="extensionId=eamodio.gitlens"]');
	let found: FrameLocator | undefined;
	await expect
		.poll(
			async () => {
				const count = await outerFrames.count();
				for (let i = 0; i < count; i++) {
					const outer = outerFrames.nth(i);
					const content = outer.contentFrame().locator('iframe#active-frame').contentFrame();
					if ((await content.locator(rootSelector).filter({ visible: true }).count()) > 0) {
						const src = await outer.getAttribute('src');
						const id = src != null ? new URL(src).searchParams.get('id') : null;
						if (id == null) continue;

						found = vscode.page
							.locator(`iframe.webview[src*="id=${id}"]`)
							.contentFrame()
							.locator('iframe#active-frame')
							.contentFrame();
						return true;
					}
				}

				return false;
			},
			{ message: `Could not find the ${label} webview among the open GitLens webviews`, timeout: MaxTimeout * 3 },
		)
		.toBe(true);

	return found!;
}

function centerFromMiddle(target: Locator): Promise<number> {
	return target.evaluate(el => {
		const r = el.getBoundingClientRect();
		return r.left + r.width / 2 - window.innerWidth / 2;
	});
}

test.describe(`RTL webviews — ${locale}`, () => {
	test.describe.configure({ mode: 'serial' });
	test.skip(!hasCatalog, `GitLens ships no ${locale} catalog yet`);

	test.beforeEach(async ({ vscode }) => {
		requirePrecondition(await vscode.gitlens.hasActivityBar(), 'Editor has no standard activity bar (e.g. Cursor)');

		expect(await vscode.gitlens.getLanguage(), 'Editor did not resolve the requested display language').toBe(
			locale,
		);
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('Commit Graph', async ({ vscode }) => {
		await using _subscription = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
			dismissOnboarding: true,
		});

		await vscode.gitlens.showCommitGraphView();
		await widenSideBarForGraph(vscode);

		const graph = await findWebview(vscode, 'button[data-roving-key="icon:branches"]', 'Commit Graph');
		// KEEP: accessible names are translated under this locale, so wait on structure, not on 'Commit graph'
		await expect(graph.locator('gl-commit-graph [role="treeitem"]').first()).toBeVisible({ timeout: MaxTimeout });

		const root = graph.locator('html');
		await expect(root, '<html> dir attribute').toHaveAttribute('dir', 'rtl');
		await expect(root, '<html> lang attribute').toHaveAttribute('lang', locale);
		await expect(root, '<html> computed direction').toHaveCSS('direction', 'rtl');
		await expect
			.poll(() => root.evaluate(el => getComputedStyle(el).getPropertyValue('--gl-dir').trim()), {
				message: '--gl-dir on <html>',
			})
			.toBe('-1');

		const engine = graph.locator('gl-commit-graph').first();
		await expect(engine, '<gl-commit-graph> dir attribute').toHaveAttribute('dir', 'ltr');
		await expect(engine, '<gl-commit-graph> computed direction').toHaveCSS('direction', 'ltr');
		await expect(graph.locator('gl-graph-header').first(), 'graph header computed direction').toHaveCSS(
			'direction',
			'rtl',
		);
		await expect
			.poll(() => centerFromMiddle(graph.locator('.sidebar[role="toolbar"]').first()), {
				message: 'sidebar rail centre, relative to the middle of the view (positive = right half)',
			})
			.toBeGreaterThan(0);
	});

	test('Welcome', async ({ vscode }) => {
		await vscode.gitlens.executeCommand('gitlens.showWelcomeView');

		const welcome = await findWebview(vscode, 'gl-welcome-app', 'Welcome');
		const collapsedChevron = welcome.locator('gl-walkthrough-step:not([expanded]) code-icon.icon').first();
		await expect(collapsedChevron).toBeAttached({ timeout: MaxTimeout });

		await expect
			.poll(
				() =>
					collapsedChevron.evaluate(el => {
						const xScale = (transform: string): number =>
							transform === 'none' ? 1 : new DOMMatrix(transform).a;
						return (
							xScale(getComputedStyle(el).transform) * xScale(getComputedStyle(el, '::before').transform)
						);
					}),
				{ message: 'collapsed walkthrough chevron-right x scale (negative = mirrored)' },
			)
			.toBeLessThan(0);
	});

	test('Settings', async ({ vscode }) => {
		await vscode.gitlens.executeCommand('gitlens.showSettingsPage');

		const settings = await findWebview(vscode, 'gl-settings-app', 'Settings');
		const nav = settings.locator('gl-settings-nav').first();
		await expect(nav).toBeVisible({ timeout: MaxTimeout });

		await expect
			.poll(() => centerFromMiddle(nav), {
				message: 'settings nav centre, relative to the middle of the page (positive = right half)',
			})
			.toBeGreaterThan(0);
	});
});
