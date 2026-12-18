/**
 * GitLens Graph — Header menus E2E Tests
 *
 * Covers the deterministic surfaces of the Commit Graph header (toolbar):
 *  - Launchpad popover's Start rows: Start Work / Start Review / Create Branch / Create Worktree /
 *    Apply-Pop Stash, wired to their commands.
 *  - Launchpad indicator: the rocket button, its not-connected state, the "Open Launchpad"
 *    action, and how the popover opens (click and hover, not focus) and closes (Esc).
 *  - Commit-signing indicator in the WIP details (gated on repo commit.gpgsign).
 *  - Pro feature badge absence — the badge was removed from the header, so it must never render
 *    regardless of subscription state.
 *
 * These assert on the header→command WIRING (the command: links the menu items carry) rather than
 * invoking the commands, which would open quick-pick wizards — those flows are covered separately
 * (quickWizard.test.ts). Launchpad PR data (network/integration-dependent) and the
 * push/pull/publish/fetch action buttons are intentionally out of scope.
 */
import * as process from 'node:process';
import type { FrameLocator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { ensureGraphDetailsPanelOpen, graphDetailsRegion, widenSideBarForGraph } from '../graphHelpers.js';
import { MaxTimeout, ShortTimeout } from '../timeouts.js';

let git: GitFixture;

function launchpadButton(webview: FrameLocator) {
	return webview.locator('gl-graph-launchpad-indicator button.action-button[aria-label^="Launchpad"]').first();
}

function openLaunchpadPopover(webview: FrameLocator) {
	return webview.locator('gl-graph-launchpad-indicator gl-popover[open]');
}

function popoverCommandLink(webview: FrameLocator, commandId: string) {
	return webview.locator(`gl-graph-launchpad-indicator [slot="content"] [href*="command:${commandId}"]`).first();
}

async function openGraph(vscode: VSCodeInstance): Promise<FrameLocator> {
	await vscode.gitlens.showCommitGraphView();
	// At the side bar's default ~300px the persistent row-actions overlay covers the WIP row's
	// subject text and intercepts the click in selectWipDetails — give the rows room first
	await widenSideBarForGraph(vscode);
	const webview = await vscode.gitlens.commitGraphViewWebview;
	expect(webview).not.toBeNull();
	await expect.poll(() => launchpadButton(webview!).count(), { timeout: 30000 }).toBeGreaterThan(0);
	// Start every test with the Launchpad popover closed. The tests share one editor, the Launchpad test ends
	// with the pointer on the rocket, and `widenSideBarForGraph` leaves it there once the side bar is wide —
	// so the rocket's hover popover stays open over the details toggle and swallows clicks on it. The pointer
	// has to leave INSIDE the webview: moved out of it, the popover never sees a mouseout (measured). The
	// header's top-left corner is the unhover point `dismissCommitHover` uses.
	await unhoverLaunchpad(webview!);
	await expect(openLaunchpadPopover(webview!)).toHaveCount(0, {
		timeout: MaxTimeout,
	});
	return webview!;
}

async function unhoverLaunchpad(webview: FrameLocator): Promise<void> {
	await webview
		.locator('gl-graph-header')
		.first()
		.hover({ force: true, position: { x: 4, y: 4 } });
}

// KEEP: click only while closed, so a retry never toggles an already-open popover shut
async function openLaunchpadMenu(webview: FrameLocator, commandInside: string): Promise<void> {
	const button = launchpadButton(webview);
	const popover = webview.locator('gl-graph-launchpad-indicator gl-popover');
	const item = popoverCommandLink(webview, commandInside);
	await expect(async () => {
		if ((await popover.getAttribute('open')) == null) {
			await button.click();
		}
		await expect(item).toBeVisible({ timeout: ShortTimeout });
	}).toPass({ timeout: MaxTimeout });
}

/** Select the WIP row and wait for its details (which host the commit box + signing indicator). */
async function selectWipDetails(webview: FrameLocator): Promise<void> {
	await ensureGraphDetailsPanelOpen(webview, MaxTimeout);
	// Identify the row by its ROLE, not by its visible text — the text gate failed here two ways. The
	// details panel this helper just opened renders its own WIP title (`.graph-details-header__wip-title-text`)
	// carrying the same string, so `.first()` could resolve to the PANEL instead of the row; a click there
	// is intercepted by the pane overlays and burns the full timeout. And under width pressure the row's
	// visible label degrades to the short `WIP` form (`wipDisplayLabel`, the first rung of
	// `computeWipRowFit`'s ladder), matching nothing at all. The row's aria-label is built from
	// `commit.message` and never sees that swap, so the accessible name identifies the row at any width.
	const wipRow = webview
		.getByRole('treeitem', { name: /Working (Changes|Tree)/ })
		.filter({ visible: true })
		.first();
	await expect(wipRow).toBeVisible({ timeout: MaxTimeout });
	// Click the message ELEMENT, not the row box. `getByText` used to resolve to this very span, so this
	// keeps the gesture the row-selection behaviour was proven with while dropping the text dependency.
	// The row box is the wrong target: it also carries the inline branch pill, and a click resolved to a
	// ref routes to the ref action instead of selecting the row. The pill renders OUTSIDE
	// `.gl-graph__message`, so the message span cannot resolve to a ref.
	await wipRow.locator('.gl-graph__message-subject').first().click();
	await ensureGraphDetailsPanelOpen(webview, MaxTimeout);
	await expect(graphDetailsRegion(webview, 'wip')).toBeVisible({
		timeout: 30000,
	});
}

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				git = new GitFixture(repoDir);
				await git.init();

				await git.commit('First commit', 'a.txt', 'v1\n');
				await git.commit('Second commit', 'a.txt', 'v2\n');
				await git.checkout('feature', true);
				await git.commit('Feature commit', 'b.txt', 'f\n');
				await git.checkout('main');

				// Enable commit signing AFTER committing (signing at commit time fails without a gpg
				// key). The WIP signing indicator only reads the config for future commits.
				await git.config('commit.gpgsign', 'true');
				// Leave an unstaged change so the WIP row renders.
				await git.createFile('a.txt', 'v2\nwip\n');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe('Graph — Header menus', () => {
	test.describe.configure({ mode: 'serial' });

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('Launchpad popover Start rows wire branch / worktree / stash commands', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6 /* Paid */,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);

		await expect(launchpadButton(webview)).toHaveAttribute('aria-haspopup', 'dialog');
		await openLaunchpadMenu(webview, 'gitlens.git.branch');

		await expect(popoverCommandLink(webview, 'gitlens.views.createWorktree')).toBeVisible();
		await expect(popoverCommandLink(webview, 'gitlens.stashesApply')).toBeVisible();
	});

	test('Launchpad popover Start rows wire start-work / start-review commands', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);

		await expect(launchpadButton(webview)).toHaveAttribute('aria-haspopup', 'dialog');
		await openLaunchpadMenu(webview, 'gitlens.startWork');

		await expect(popoverCommandLink(webview, 'gitlens.startReview')).toBeVisible();
	});

	test('Launchpad indicator shows the not-connected state and Open Launchpad action', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);

		// No integration is connected in the test environment, so the indicator advertises that.
		const button = launchpadButton(webview);
		await expect(button).toBeVisible({ timeout: MaxTimeout });
		await expect(button).toHaveAttribute('aria-label', /connect an integration/i);

		await button.hover();
		await expect(openLaunchpadPopover(webview)).toHaveCount(1, {
			timeout: MaxTimeout,
		});
		await expect(popoverCommandLink(webview, 'gitlens.showLaunchpad')).toBeVisible({ timeout: MaxTimeout });
	});

	test('Launchpad popover opens on click, not on focus, and Esc returns focus to the rocket', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);
		const button = launchpadButton(webview);
		await expect(button).toBeVisible({ timeout: MaxTimeout });

		await button.focus();
		await expect(button).toBeFocused();
		// KEEP: wait past the popover's 500ms show delay, or the closed assertion passes vacuously
		await vscode.page.waitForTimeout(1000);
		await expect(openLaunchpadPopover(webview)).toHaveCount(0);
		await expect(button).toHaveAttribute('aria-expanded', 'false');

		// KEEP: assert it stays open after the pointer leaves; a hover-only open would close
		await openLaunchpadMenu(webview, 'gitlens.showLaunchpad');
		await unhoverLaunchpad(webview);
		await vscode.page.waitForTimeout(1000);
		await expect(openLaunchpadPopover(webview)).toHaveCount(1);
		await expect(button).toHaveAttribute('aria-expanded', 'true');

		await webview.locator('gl-graph-launchpad-indicator .popover__footer gl-button').first().press('Escape');
		await expect(openLaunchpadPopover(webview)).toHaveCount(0, { timeout: MaxTimeout });
		await expect(button).toBeFocused();
	});

	test('Launchpad popover Start row runs its command from the keyboard', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);
		const button = launchpadButton(webview);
		await expect(button).toBeVisible({ timeout: MaxTimeout });

		await button.press('ArrowDown');
		await expect(openLaunchpadPopover(webview)).toHaveCount(1, { timeout: MaxTimeout });

		await vscode.page.keyboard.press('End');
		await vscode.page.keyboard.press('ArrowUp');
		await vscode.page.keyboard.press('ArrowUp');
		await expect(
			webview.locator('gl-graph-launchpad-indicator menu-item a[href*="command:gitlens.git.branch"]'),
		).toBeFocused({ timeout: MaxTimeout });

		await vscode.page.keyboard.press('Enter');
		const quickPick = vscode.gitlens.quickPick;
		await quickPick.waitForVisible();
		await quickPick.waitForTitle(/Create Branch/);
		await vscode.page.keyboard.press('Escape');
		await quickPick.waitForHidden();

		await expect(webview.locator('gl-graph-header').first()).toBeVisible({ timeout: MaxTimeout });
		await expect(button).toBeVisible({ timeout: MaxTimeout });
	});

	test('Pro feature badge is not shown in the header, even for a non-paid (trial) subscription', async ({
		vscode,
	}) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 3 /* Trial */,
		});

		const webview = await openGraph(vscode);

		await expect(launchpadButton(webview)).toBeVisible({
			timeout: MaxTimeout,
		});
		await expect(webview.locator('.titlebar gl-feature-badge')).toHaveCount(0);
	});

	test('WIP details show the commit-signing indicator when signing is enabled', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		const webview = await openGraph(vscode);
		await selectWipDetails(webview);

		const indicator = webview.locator('.signing-indicator').first();
		await expect(indicator).toBeVisible({ timeout: MaxTimeout });
		await expect(indicator).toHaveAttribute('aria-label', /Commits will be signed using/i);
	});

	// Runs last: disabling commit.gpgsign mutates the shared repo, so no later test may depend on
	// signing being on (serial mode guarantees ordering).
	test('WIP details omit the signing indicator when signing is disabled', async ({ vscode }) => {
		await using _ = await vscode.gitlens.startSubscriptionSimulation({
			state: 6,
			planId: 'pro',
		});

		await git.config('commit.gpgsign', 'false');
		await vscode.gitlens.executeCommand('gitlens.views.graph.refresh');

		const webview = await openGraph(vscode);
		await selectWipDetails(webview);

		// Anchor on the commit box rendering first: the signing indicator (and its host box) render
		// asynchronously after the WIP panel appears, so a bare count-0 poll would pass instantly on
		// the pre-render gap — before the disabled config could ever matter. Once the box is up, the
		// prior test's indicator is still shown from the cached (enabled) signing config until the
		// external `.git/config` edit propagates (repo watcher: `config` → git-cache reset → WIP
		// re-push), so poll until it actually clears. The generous timeout absorbs the watcher latency.
		await expect(webview.locator('gl-commit-box').first()).toBeVisible({ timeout: MaxTimeout });
		await expect
			.poll(() => webview.locator('.signing-indicator').count(), {
				timeout: 30000,
			})
			.toBe(0);
	});
});
