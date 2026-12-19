/**
 * GitLens Quick Wizard E2E Tests
 *
 * Comprehensive tests for all Git Commands quick wizard flows.
 * Tests verify:
 * 1. Every step in every flow is reachable
 * 2. Back navigation works correctly at each step
 * 3. Correct titles and placeholders at each step
 * 4. Cross-flow transitions (e.g., branch create → worktree create)
 * 5. Edge cases (e.g., branches linked to worktrees)
 *
 * Commands covered:
 * - Branch: create, delete, prune, rename, upstream
 * - Tag: create, delete
 * - Stash: push, pop, apply, drop, list, rename
 * - Remote: add, remove, prune
 * - Worktree: open, create, delete
 * - Fetch, Pull, Push
 * - Switch/Checkout
 * - Merge, Rebase, Cherry-pick
 * - Reset, Revert, Log, Show, Search, Status
 *
 * Testing Strategy for Back Navigation:
 * - Each test navigates forward to a specific step
 * - Then navigates backward to verify the previous step is correctly restored
 * - Verifies step identity via title/placeholder patterns
 *
 * Note: Navigation helpers (goBackAndVerify, waitForStep, etc.) are now part of
 * the QuickPick component in tests/e2e/pageObjects/components/quickPick.ts
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import type { QuickPick, Step } from '../pageObjects/components/quickPick.js';
import type { GitLensPage } from '../pageObjects/gitLensPage.js';
import { ShortTimeout } from '../timeouts.js';

/** Git fixture for test repository */
let git: GitFixture;
let repoDir: string;

// Configure vscodeOptions with setup callback to create test repo with worktrees
const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				repoDir = await createTmpDir();
				git = new GitFixture(repoDir);
				await git.init();
				// KEEP: a user's global tag.gpgSign makes `git tag` wait on an editor for a message
				await git.config('tag.gpgSign', 'false');

				// Create branches for testing
				await git.branch('feature-1');
				await git.branch('feature-2');
				await git.branch('feature-with-worktree');
				await git.branch('develop');

				// Create some commits and tags on main
				await git.commit('Second commit', 'file2.txt', 'content 2');
				await git.tag('v1.0.0');
				await git.commit('Third commit', 'file3.txt', 'content 3');
				await git.tag('v1.1.0');
				await git.commit('Fourth commit', 'file4.txt', 'content 4');

				// Create commits on feature-1 for cherry-pick testing
				// (these will be unique commits not on main)
				await git.checkout('feature-1');
				await git.commit('Feature 1 commit A', 'feature1-a.txt', 'feature 1 content A');
				await git.commit('Feature 1 commit B', 'feature1-b.txt', 'feature 1 content B');
				await git.checkout('main');

				// Create a worktree for testing worktree-linked branch scenarios.
				// Retry to handle transient filesystem errors under parallel load: lock-file conflicts
				// from VS Code's background git operations and Windows file locking (antivirus/indexing),
				// which surface as either `index.lock` or `fatal: Could not write new index file`.
				// Use a FRESH path per attempt — a partial `worktree add` leaves the target directory
				// behind, so retrying the same path would fail with "already exists". The name embeds the
				// worker-unique repo dir name (`gltest-e2e-…`) so sibling worktrees can't collide across
				// workers in the shared temp parent. On failure, remove the orphaned directory and prune
				// the stale admin entry before retrying.
				const maxAttempts = 5;
				for (let attempt = 0; attempt < maxAttempts; attempt++) {
					const worktreeDir = path.join(repoDir, '..', `worktree-${path.basename(repoDir)}-${attempt}`);
					try {
						await git.worktree(worktreeDir, 'feature-with-worktree');
						break;
					} catch (ex) {
						const message = String(ex);
						const transient =
							message.includes('index.lock') || message.includes('Could not write new index file');
						if (attempt < maxAttempts - 1 && transient) {
							await fs.rm(worktreeDir, { recursive: true, force: true }).catch(() => {});
							await git.pruneWorktrees().catch(() => {});
							await new Promise(resolve => setTimeout(resolve, 1000));
							continue;
						}
						throw ex;
					}
				}

				// Create stashes for testing stash commands
				// Stash 1: Working tree changes (must include untracked since file is new)
				await git.createFile('stash-test-1.txt', 'stash content 1');
				await git.stash('Test stash 1', { includeUntracked: true });

				// Stash 2: More changes (must include untracked since file is new)
				await git.createFile('stash-test-2.txt', 'stash content 2');
				await git.stash('Test stash 2', { includeUntracked: true });

				// Add a remote for testing remote commands
				await git.addRemote('origin', 'https://github.com/example/repo.git');

				// Create fake remote tracking branches for testing upstream flows
				await git.createRemoteBranch('origin', 'main');
				await git.createRemoteBranch('origin', 'develop');

				// Create a branch with a missing upstream for testing branch prune
				// This simulates a branch that was tracking a remote branch that has been deleted
				await git.branch('stale-feature');
				await git.setUpstream('stale-feature', 'origin/stale-feature');

				// Give the worktree's branch a missing upstream too, so branch prune has a branch that
				// both qualifies for pruning and is checked out in a worktree (config-only, so this is
				// safe on a branch checked out elsewhere)
				await git.setUpstream('feature-with-worktree', 'origin/feature-with-worktree');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

async function selectCommandAndWaitForStepWithOptionalRepo(
	{ gitlens, gitlens: { quickPick }, page }: VSCodeInstance,
	command: string,
	step: Step,
	multipleRepos?: boolean,
): Promise<void> {
	await gitlens.executeCommand('gitlens.gitCommands');
	await quickPick.waitForVisible();

	// Select the command
	await quickPick.waitForStep({ placeholder: /Choose a command/ });
	// Type the command to filter the list
	await quickPick.enterTextAndWaitForItems(command);
	await quickPick.selectItem(new RegExp(command, 'i'));

	// May get a repo picker step if multiple repos exist
	const index = await quickPick.waitForAnyStep([{ placeholder: /Choose a repository/ }, step]);
	if (index === 0) {
		// Repo picker, select repo then wait for step
		await quickPick.enterTextAndWaitForItems('gltest');
		if (multipleRepos) {
			await quickPick.selectItemMulti(/gltest/i);
		} else {
			await quickPick.selectItem(/gltest/i);
		}

		await page.waitForTimeout(ShortTimeout / 2);
		await quickPick.waitForStep(step);
	}

	await page.waitForTimeout(ShortTimeout / 2);
}

async function selectCommandSubcommandAndWaitForStepWithOptionalRepo(
	{ gitlens, gitlens: { quickPick }, page }: VSCodeInstance,
	command: string,
	subcommand: string,
	step: Step,
): Promise<void> {
	await gitlens.executeCommand('gitlens.gitCommands');
	await quickPick.waitForVisible();

	// Select the command
	await quickPick.waitForStep({ placeholder: /Choose a command/ });
	// Type the command to filter the list
	await quickPick.enterTextAndWaitForItems(command);
	await quickPick.selectItem(new RegExp(command, 'i'));

	await quickPick.waitForStep({ placeholder: new RegExp(`Choose a ${command} command`, 'i') });
	await quickPick.enterTextAndWaitForItems(subcommand);
	await quickPick.selectItem(new RegExp(subcommand, 'i'));

	// Select subcommand - but first check if a repo picker appeared
	const index = await quickPick.waitForAnyStep([{ placeholder: /Choose a repository/ }, step]);
	if (index === 0) {
		// Repo picker, select repo then wait for step
		await quickPick.enterTextAndWaitForItems('gltest');
		await quickPick.selectItem(/gltest/i);

		await page.waitForTimeout(ShortTimeout / 2);
		await quickPick.waitForStep(step);
	}

	await page.waitForTimeout(ShortTimeout / 2);
}

async function reverseCommandAndRepo({ gitlens: { quickPick }, page }: VSCodeInstance): Promise<void> {
	// Wait for quick pick to settle before going back
	await page.waitForTimeout(ShortTimeout / 2);

	// Back from current step → (repo) → command
	await quickPick.goBack();
	const index = await quickPick.waitForAnyStep([
		{ placeholder: /Choose a repository/ },
		{ placeholder: /Choose a command/ },
	]);
	if (index === 0) {
		// Back from repo → command
		await quickPick.goBackAndWaitForStep({ placeholder: /Choose a command/ });
	}
}

async function reverseCommandSubcommandAndRepo(
	{ gitlens: { quickPick }, page }: VSCodeInstance,
	command: string,
): Promise<void> {
	// Wait for quick pick to settle before going back
	await page.waitForTimeout(ShortTimeout / 2);

	// Back from current step → (repo) → subcommand
	await quickPick.goBack();
	const index = await quickPick.waitForAnyStep([
		{ placeholder: /Choose a repository/ },
		{ placeholder: new RegExp(`Choose a ${command} command`, 'i') },
	]);
	if (index === 0) {
		// Back from repo → subcommand
		await quickPick.goBackAndWaitForStep({ placeholder: new RegExp(`Choose a ${command} command`, 'i') });
	}

	// Back from subcommand → command
	await quickPick.goBackAndWaitForStep({ placeholder: /Choose a command/ });
}

/**
 * Reads a confirm toggle row's checked state. `getVisibleItems()` returns text only, and a toggle's
 * state lives in its checkbox icon (`gitlens-checkbox-checked` / `-unchecked`), so read the row's markup.
 */
async function isToggleChecked(quickPick: QuickPick, label: string | RegExp): Promise<boolean> {
	const row = await quickPick.getVisibleItem(label);
	return (await row.innerHTML()).includes('gitlens-checkbox-checked');
}

/**
 * Helper to test direct commands that open at a specific step.
 * Executes the command, waits for the quick pick, verifies the expected step title, then cancels.
 */
async function testDirectGitCommand(gitlens: GitLensPage, suffix: string, step: Step): Promise<void> {
	const { quickPick } = gitlens;

	await gitlens.executeCommand(`gitlens.git.${suffix}`);
	await quickPick.waitForVisible();
	await quickPick.waitForStep(step);

	await quickPick.cancel();
	expect(await quickPick.isVisible()).toBeFalsy();
}

test.describe('Quick Wizard — Branch Commands', () => {
	// Enable Pro features for all branch tests since branches can be linked to worktrees (Pro feature)
	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.startSubscriptionSimulation();
	});
	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation();
	});

	test.describe('Branch Create Flow', () => {
		test('Complete flow: command → subcommand → reference → name → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'create', {
				title: /Create Branch/,
				placeholder: /Choose a base/i,
			});

			// Select `main` as base reference
			await quickPick.selectItem(/main/i);

			// Enter branch name
			await quickPick.waitForStep({ title: /Create Branch/, placeholder: /Branch name/i });
			await quickPick.enterTextAndSubmit('test-branch-create');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Create Branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → name
			await quickPick.goBackAndWaitForStep({ title: /Create Branch/, placeholder: /Branch name/i });

			// Back from name → reference
			await quickPick.goBackAndWaitForStep({ title: /Create Branch/, placeholder: /Choose a base/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Branch Delete Flow', () => {
		test('Complete flow: command → subcommand → branches → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'delete', {
				title: /Delete Branch/,
				placeholder: /Choose branch/i,
			});

			// Select a branch to delete (use feature-2 which has no worktree)
			await quickPick.enterTextAndWaitForItems('feature-2');
			await quickPick.selectItemMulti(/feature-2/);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Delete Branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Delete Branch/, placeholder: /Choose branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('COMMUNITY: Worktree delete flow: command → subcommand → branches → worktree confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				gitlens,
			},
		}) => {
			// Stop subscription simulation to test as community user
			await gitlens.stopSubscriptionSimulation();

			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'delete', {
				title: /Delete Branch/,
				placeholder: /Choose branch/i,
			});

			// Select the branch that has a worktree
			await quickPick.enterTextAndWaitForItems('feature-with-worktree');
			await quickPick.selectItemMulti(/feature-with-worktree/i);

			// Git refuses to delete a branch that's checked out in a worktree, so branch delete hands off
			// entirely to the worktree wizard -- one wizard, one confirm, both deletions. For a Community
			// user that hand-off lands on the worktrees access gate, which never reaches the confirm, so
			// only the title (the hand-off's, not "Delete Worktrees") is observable here.
			await quickPick.waitForStep({
				title: /Delete Branch & Worktree/i,
				placeholder: /GitLens Pro/i,
			});

			// === REVERSE NAVIGATION ===

			// Back from the access gate → branch
			await quickPick.goBackAndWaitForStep({ title: /Delete Branch/, placeholder: /Choose branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('PRO: Worktree delete flow: command → subcommand → branches → worktree confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'delete', {
				title: /Delete Branch/,
				placeholder: /Choose branch/i,
			});

			// Select the branch that has a worktree
			await quickPick.enterTextAndWaitForItems('feature-with-worktree');
			await quickPick.selectItemMulti(/feature-with-worktree/i);

			// Git refuses to delete a branch that's checked out in a worktree, so branch delete hands off
			// entirely to the worktree wizard -- one wizard, one confirm, both deletions
			await quickPick.waitForStep({ title: /Confirm Delete Branch & Worktree/i });

			// Delete Branch is seeded on for that hand-off -- it's what actually deletes the branch.
			// Match it on its detail, which is unique and state-independent (see the standalone worktree
			// delete toggles spec for why labels are a trap here).
			const deleteBranchToggle = 'Also delete the branch checked out in the worktree';
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes(deleteBranchToggle))).toBeTruthy();
			expect(await isToggleChecked(quickPick, deleteBranchToggle)).toBeTruthy();

			// Note: The full flow would continue to delete the worktree and the branch together,
			// but we stop here to test navigation without actually performing destructive operations

			// === REVERSE NAVIGATION ===

			// Back from worktree confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Delete Branch/, placeholder: /Choose branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Branch Rename Flow', () => {
		test('Complete flow: command → subcommand → branch → name → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'rename', {
				title: /Rename Branch/,
				placeholder: /Choose a branch/i,
			});

			// Select a branch to rename (feature-2)
			await quickPick.selectItem('feature-2');

			// Enter new name
			await quickPick.waitForStep({ title: /Rename Branch/, placeholder: /Branch name/i });
			await quickPick.enterTextAndSubmit('feature-2-renamed');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Rename Branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → name
			await quickPick.goBackAndWaitForStep({ title: /Rename Branch/, placeholder: /Branch name/i });

			// Back from name → branch
			await quickPick.goBackAndWaitForStep({ title: /Rename Branch/, placeholder: /Choose a branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Branch Upstream Flow', () => {
		test('Complete flow: command → subcommand → branch → upstream → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'upstream', {
				title: /Change Upstream/i,
				placeholder: /Choose a branch/i,
			});

			// Select a branch to change upstream
			await quickPick.selectItem(/feature-1/i);

			// Select an upstream remote branch
			await quickPick.waitForStep({ title: /Change Upstream/i, placeholder: /Choose an upstream/i });
			await quickPick.selectItem(/origin\/main/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm (Change|Set|Unset) Upstream/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → upstream
			await quickPick.goBackAndWaitForStep({
				title: /Change Upstream/i,
				placeholder: /Choose an upstream/i,
			});

			// Back from upstream → branch
			await quickPick.goBackAndWaitForStep({ title: /Change Upstream/i, placeholder: /Choose a branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Branch Prune Flow', () => {
		test('Complete flow: command → subcommand → branches → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'prune', {
				title: /Prune Branch/,
				placeholder: /Choose branches/i,
			});

			await quickPick.waitForItems();
			expect(await quickPick.locator.locator('.quick-input-list [role=checkbox]').count()).toBeGreaterThan(0);
			expect(
				await quickPick.locator.locator('.quick-input-list [role=checkbox][aria-checked="true"]').count(),
			).toBe(0);

			// Select a branch with missing upstreams
			await quickPick.selectItemMulti(/stale-feature/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Prune Branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Prune Branch/, placeholder: /Choose branches/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Worktree prune flow: command → subcommand → branches → worktree confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'branch', 'prune', {
				title: /Prune Branch/,
				placeholder: /Choose branches/i,
			});

			// Select the branch with a missing upstream that also has a worktree
			await quickPick.enterTextAndWaitForItems('feature-with-worktree');
			await quickPick.selectItemMulti(/feature-with-worktree/i);

			// Hands off to the worktree wizard, which keeps each verb on its own noun -- `git worktree
			// prune` means something else entirely, so the worktree is deleted, not pruned
			await quickPick.waitForStep({ title: /Confirm Prune Branch & Delete Worktree/i });

			const deleteBranchToggle = 'Also delete the branch checked out in the worktree';
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes(deleteBranchToggle))).toBeTruthy();
			expect(await isToggleChecked(quickPick, deleteBranchToggle)).toBeTruthy();

			// A pruned branch's upstream is gone by definition, so there's nothing to offer deleting
			expect(items.some(item => item.includes("Also delete the branch's upstream"))).toBeFalsy();

			// === REVERSE NAVIGATION ===

			// Back from worktree confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Prune Branch/, placeholder: /Choose branches/i });

			await reverseCommandSubcommandAndRepo(vscode, 'branch');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Switch Command', () => {
	// Enable Pro features since switch can work with branches linked to worktrees (Pro feature)
	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.startSubscriptionSimulation();
	});
	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation();
	});

	test('Complete flow: command → branch picker → confirm & reverse', async ({
		vscode,
		vscode: {
			gitlens: { quickPick },
		},
	}) => {
		await selectCommandAndWaitForStepWithOptionalRepo(
			vscode,
			'switch',
			{
				title: /Switch/i,
				placeholder: /Choose a branch/i,
			},
			true,
		);

		// Select a branch to switch to
		await quickPick.enterTextAndWaitForItems('feature-1');
		await quickPick.selectItem(/feature-1/i);

		// Confirm step
		await quickPick.waitForStep({ title: /Confirm Switch/i });

		// === REVERSE NAVIGATION ===

		// Back from confirm → branch
		await quickPick.goBackAndWaitForStep({ title: /Switch/i, placeholder: /Choose a branch/i });

		await reverseCommandAndRepo(vscode);

		await quickPick.cancel();
		expect(await quickPick.isVisible()).toBeFalsy();
	});
});

test.describe('Quick Wizard — Tag Commands', () => {
	test.describe('Tag Create Flow', () => {
		test('Complete flow: command → subcommand → reference → name → message → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'tag', 'create', {
				title: /Create Tag/,
				placeholder: /Choose a branch or tag/i,
			});

			// Select `main` branch as reference
			await quickPick.selectItem(/main/i);

			// Enter tag name
			await quickPick.waitForStep({ title: /Create Tag/, placeholder: /Tag name/i });
			await quickPick.enterTextAndSubmit('v2.0.0');

			// Enter tag message
			await quickPick.waitForStep({ title: /Create Tag/, placeholder: /provide an optional message/i });
			await quickPick.enterTextAndSubmit('Release 2.0.0');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Create Tag/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → message
			await quickPick.goBackAndWaitForStep({ title: /Create Tag/, placeholder: /provide an optional message/i });

			// Back from message → name
			await quickPick.goBackAndWaitForStep({ title: /Create Tag/, placeholder: /Tag name/i });

			// Back from name → reference
			await quickPick.goBackAndWaitForStep({ title: /Create Tag/, placeholder: /Choose a branch or tag/i });

			await reverseCommandSubcommandAndRepo(vscode, 'tag');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Existing name: only Force Create Tag is offered and it moves the tag', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			const mainSha = await git.getSha('main');
			expect(await git.getSha('v1.0.0^{commit}')).not.toBe(mainSha);

			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'tag', 'create', {
				title: /Create Tag/,
				placeholder: /Choose a branch or tag/i,
			});

			await quickPick.selectItem(/main/i);

			await quickPick.waitForStep({ title: /Create Tag/, placeholder: /Tag name/i });
			await quickPick.enterText('v1.0.0');
			await expect(quickPick.locator.locator('.quick-input-message')).toContainText(
				"A tag named 'v1.0.0' already exists",
			);
			await expect(quickPick.locator.locator('.monaco-inputbox')).toHaveClass(/\bwarning\b/);
			await quickPick.submit();

			await quickPick.waitForStep({ title: /Create Tag/, placeholder: /provide an optional message/i });
			await quickPick.submit();

			await quickPick.waitForStep({ title: /Confirm Create Tag/i });
			const items = await quickPick.getVisibleItems();
			expect(items[0]).toMatch(/Force Create Tag.*Will move the existing tag v1\.0\.0/);
			expect(items.some(i => i.includes('Will create a new tag'))).toBe(false);
			expect(items.some(i => i.includes("Don't Ask Again"))).toBe(false);

			await quickPick.selectItem(/Force Create Tag/);
			await quickPick.waitForHidden();

			await expect.poll(() => git.getSha('v1.0.0^{commit}')).toBe(mainSha);
		});
	});

	test.describe('Tag Delete Flow', () => {
		test('Complete flow: command → subcommand → pick tags → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'tag', 'delete', {
				title: /Delete Tag/,
				placeholder: /Choose tags to delete/i,
			});

			// Select a tag to delete (use v1.1.0)
			await quickPick.selectItemMulti(/v1\.1\.0/);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Delete Tag/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → tag
			await quickPick.goBackAndWaitForStep({ title: /Delete Tag/, placeholder: /Choose tags to delete/i });

			await reverseCommandSubcommandAndRepo(vscode, 'tag');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Stash Commands', () => {
	test.describe('Stash Push Flow', () => {
		test('Complete flow: command → subcommand → message → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			// "Reverses the stash push wizard" (ed34a9fbd) had once put the confirm ahead of the message
			// input, gating it on `!steps.isAtStep(Steps.InputMessage)`. The confirm-grammar conversion
			// (76a9d1425) dropped that gate, so the order is back to repo → message → confirm.
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'push', {
				title: /Push Stash/i,
				placeholder: /Stash message/i,
			});

			// Submitting a message is safe: the confirm step still stands between it and execution.
			await quickPick.enterTextAndSubmit('e2e stash message');

			// Confirm step (title and placeholder both carry the "Confirm" prefix)
			await quickPick.waitForStep({ title: /Confirm Push Stash/i, placeholder: /Confirm Push Stash/i });

			// === REVERSE NAVIGATION ===
			// Do not select a confirm row — that would execute the stash. Navigate back instead.

			// Back from confirm → message
			await quickPick.goBackAndWaitForStep({ title: /Push Stash/i, placeholder: /Stash message/i });

			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Stash List Flow', () => {
		test('Complete flow: command → subcommand → stash picker → show (files) → show (commands) & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'list', {
				title: /Stashes/i,
				placeholder: /Choose a stash/i,
			});

			// Ensure items appear
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Select a stash to show
			await quickPick.selectItem(/Test stash/i);

			// Show step - starts in commands mode (placeholder is the stash description)
			await quickPick.waitForStep({ title: /Stash #/i, placeholder: /Stash #.*Test stash/i });

			// Verify we're in commands mode by checking for the toggle to files hint
			let items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*files/i.test(item))).toBeTruthy();

			// Toggle to files mode (click the toggle item with hint about files)
			await quickPick.selectItem(/Click to see.*files/i);

			// Verify we're now in files mode by checking for the toggle back to actions hint
			await quickPick.waitForStep({ title: /Stash #/i });
			items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*actions/i.test(item))).toBeTruthy();

			// === REVERSE NAVIGATION ===

			// Back from files → stash picker (toggle doesn't add to history, so back skips commands mode)
			await quickPick.goBackAndWaitForStep({ title: /Stashes/i, placeholder: /Choose a stash/i });

			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Toggle multiple times: files → commands → files, then back should go directly to stash list', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'list', {
				title: /Stashes/i,
				placeholder: /Choose a stash/i,
			});

			// Select a stash to show
			await quickPick.selectItem(/Test stash/i);

			// Start in commands mode
			await quickPick.waitForStep({ title: /Stash #/i });
			let items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*files/i.test(item))).toBeTruthy();

			// Toggle to files mode
			await quickPick.selectItem(/Click to see.*files/i);
			await quickPick.waitForStep({ title: /Stash #/i });
			items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*actions/i.test(item))).toBeTruthy();

			// Toggle back to commands mode
			await quickPick.selectItem(/Click to see.*actions/i);
			await page.waitForTimeout(ShortTimeout); // Give time for the step to update
			await quickPick.waitForStep({ title: /Stash #/i });
			items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*files/i.test(item))).toBeTruthy();

			// Back from commands → should go directly to stash picker (not through files mode)
			await quickPick.goBackAndWaitForStep({ title: /Stashes/i, placeholder: /Choose a stash/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Stash Apply Flow', () => {
		test('Complete flow: command → subcommand → stash picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'apply', {
				title: /Apply Stash/i,
				placeholder: /Choose a stash/i,
			});

			// Select a stash to apply
			await quickPick.selectItem(/Test stash/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Apply Stash/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → stash
			await quickPick.goBackAndWaitForStep({ title: /Apply Stash/i, placeholder: /Choose a stash/i });

			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Stash Pop Flow', () => {
		test('Complete flow: command → subcommand → stash picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'pop', {
				title: /Pop Stash/i,
				placeholder: /Choose a stash/i,
			});

			// Select a stash to pop
			await quickPick.selectItem(/Test stash/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Pop Stash/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → stash
			await quickPick.goBackAndWaitForStep({ title: /Pop Stash/i, placeholder: /Choose a stash/i });

			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Stash Drop Flow', () => {
		test('Complete flow: command → subcommand → stash picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'drop', {
				title: /Drop Stash/i,
				placeholder: /Choose stashes/i,
			});

			// Select a stash to drop
			await quickPick.selectItemMulti(/Test stash/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Drop Stash/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → stash
			await quickPick.goBackAndWaitForStep({ title: /Drop Stash/i, placeholder: /Choose stashes/i });

			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Stash Rename Flow', () => {
		test('Complete flow: command → subcommand → stash → message → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'stash', 'rename', {
				title: /Rename Stash/i,
				placeholder: /Choose a stash/i,
			});

			// Select a stash to rename
			await quickPick.selectItem(/Test stash/i);

			// Enter new message
			await quickPick.waitForStep({ title: /Rename Stash/i, placeholder: /Stash message/i });
			await quickPick.enterTextAndSubmit('Renamed stash');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Rename Stash/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → message input
			await quickPick.goBackAndWaitForStep({ title: /Rename Stash/i, placeholder: /Stash message/i });

			// Back from message input → stash picker (input fields require two backs)
			await quickPick.goBackAndWaitForStep({ title: /Rename Stash/i, placeholder: /Choose a stash/i });

			// Now use helper to navigate back through subcommand to command
			await reverseCommandSubcommandAndRepo(vscode, 'stash');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Remote Commands', () => {
	test.describe('Remote Add Flow', () => {
		test('Complete flow: command → subcommand → name → url → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'remote', 'add', {
				title: /Add Remote/i,
				placeholder: /Remote name/i,
			});

			// Enter new remote name
			await quickPick.enterTextAndSubmit('upstream');

			// Enter remote url
			await quickPick.waitForStep({ title: /Add Remote/i, placeholder: /Remote URL/i });
			await quickPick.enterTextAndSubmit('https://github.com/example/repo.git');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Add Remote/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → url input
			await quickPick.goBackAndWaitForStep({ title: /Add Remote/i, placeholder: /Remote URL/i });

			// Back from url input → name input
			await quickPick.goBackAndWaitForStep({ title: /Add Remote/i, placeholder: /Remote name/i });

			await reverseCommandSubcommandAndRepo(vscode, 'remote');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Remote Prune Flow', () => {
		test('Complete flow: command → subcommand → pick remote → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'remote', 'prune', {
				title: /Prune Remote/i,
				placeholder: /Choose a remote/i,
			});

			// Select remote to prune
			await quickPick.selectItem(/origin/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Prune Remote/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → remote picker
			await quickPick.goBackAndWaitForStep({ title: /Prune Remote/i, placeholder: /Choose a remote/i });

			await reverseCommandSubcommandAndRepo(vscode, 'remote');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Remote Remove Flow', () => {
		test('Complete flow: command → subcommand → pick remote → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'remote', 'remove', {
				title: /Remove Remote/i,
				placeholder: /Choose remote/i,
			});

			// Select remote to remove
			await quickPick.selectItem(/origin/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Remove Remote/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → remote picker
			await quickPick.goBackAndWaitForStep({ title: /Remove Remote/i, placeholder: /Choose remote/i });

			await reverseCommandSubcommandAndRepo(vscode, 'remote');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Fetch/Pull/Push Commands', () => {
	test.describe('Fetch Flow', () => {
		test('Complete flow: command → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'fetch', { title: /Confirm Fetch/i }, true);

			// === REVERSE NAVIGATION ===

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Pull Flow', () => {
		test('Complete flow: command → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'pull', { title: /Confirm Pull/i }, true);

			// === REVERSE NAVIGATION ===

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Push Flow', () => {
		test('Complete flow: command → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			// The fixture's `main` has no upstream (only `origin` exists), so Push confirms publishing it, not a push
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'push', { title: /Confirm Publish/i }, true);

			// === REVERSE NAVIGATION ===

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Merge/Rebase/Cherry-pick/Reset/Revert Commands', () => {
	// Enable Pro features since these commands work with branches that could be linked to worktrees (Pro feature)
	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.startSubscriptionSimulation();
	});
	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation();
	});

	test.describe('Merge Flow', () => {
		test('Complete flow: command → branch → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'merge', {
				title: /Merge/i,
				placeholder: /Choose a branch/i,
			});

			// Select a branch to merge (feature-1 has unique commits)
			await quickPick.enterTextAndWaitForItems('feature-1');
			await quickPick.selectItem(/feature-1/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Merge feature-1 into main/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Merge/i, placeholder: /Choose a branch/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Select current branch forces commit selection: command → branch (main) → commits & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'merge', {
				title: /Merge/i,
				placeholder: /Choose a branch/i,
			});

			// Select the current branch (main) - this should force commit selection
			// Use a pattern that matches "main" at the start but allows for additional text (icons, description)
			await quickPick.selectItem(/^\s*main\s/i);

			// Select a commit to merge
			await quickPick.waitForStep({ title: /Merge/i, placeholder: /Choose a commit/i });
			await quickPick.enterTextAndWaitForItems('Fourth');
			await quickPick.selectItem(/Fourth commit/i);

			await quickPick.waitForStep({ title: /Confirm Merge/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Merge/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Merge/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Toggle commit selection: command → toggle row → branch → commits & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'merge', {
				title: /Merge/i,
				placeholder: /Choose a branch/i,
			});

			// `76a9d1425` dropped the icon-only title-bar toggle in favour of a worded row at the top of
			// the ref list. It is a `Directive.Noop` checkbox, so selecting it flips the pick-commit
			// state in place and stays on this step instead of advancing.
			await quickPick.selectItem(/Choose a Specific Commit/i);

			// Still on the branch step — the toggle modifies it rather than moving past it
			await quickPick.waitForStep({ title: /Merge/i, placeholder: /Choose a branch/i });

			// Select a branch (with the toggle on, selecting a branch leads to the commit step)
			await quickPick.enterTextAndWaitForItems('feature-1');
			await quickPick.selectItem(/feature-1/i);
			await page.waitForTimeout(ShortTimeout);

			// Should go to commit selection step (because toggle was enabled)
			await quickPick.waitForStep({ title: /Merge/i, placeholder: /Choose a commit/i });

			// Select a commit to merge
			await quickPick.selectItem(/Feature 1 commit/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Merge/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Merge/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Merge/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Rebase Flow', () => {
		test('Complete flow: command → branch → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'rebase', {
				title: /Rebase/i,
				placeholder: /Choose a branch/i,
			});

			// Select a branch to rebase onto
			await quickPick.enterTextAndWaitForItems('feature-1');
			await quickPick.selectItem(/feature-1/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Rebase/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a branch/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Select current branch + current commit: command → branch (main) → commits -> confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'rebase', {
				title: /Rebase/i,
				placeholder: /Choose a branch/i,
			});

			// Select the current branch (main) forces commit selection
			// Use a pattern that matches "main" at the start but allows for additional text (icons, description)
			await quickPick.selectItem(/^\s*main\s/i);
			await page.waitForTimeout(ShortTimeout);

			// Select the most recent commit (Fourth commit) - rebasing onto HEAD results in "Nothing to rebase"
			await quickPick.waitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });
			await quickPick.enterTextAndWaitForItems('Fourth');
			await quickPick.selectItem(/Fourth commit/i);

			await quickPick.waitForStep({ title: /Confirm Rebase main onto/i, placeholder: /Nothing to rebase/i });

			// === REVERSE NAVIGATION ===

			// Back confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Select current branch + non-current commit: command → branch (main) → commits → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'rebase', {
				title: /Rebase/i,
				placeholder: /Choose a branch/i,
			});

			// Select the current branch (main) forces commit selection
			// Use a pattern that matches "main" at the start but allows for additional text (icons, description)
			await quickPick.selectItem(/^\s*main\s/i);
			await page.waitForTimeout(ShortTimeout);

			// Select an older commit (Third commit) - allows a real rebase operation
			await quickPick.waitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });
			await quickPick.enterTextAndWaitForItems('Third');
			await quickPick.selectItem(/Third commit/i);

			await quickPick.waitForStep({ title: /Confirm Rebase main onto/i, placeholder: /Confirm Rebase/i });

			// === REVERSE NAVIGATION ===

			// Back confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Toggle commit selection: command → toggle row → branch → commits → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'rebase', {
				title: /Rebase/i,
				placeholder: /Choose a branch/i,
			});

			// `76a9d1425` dropped the icon-only title-bar toggle in favour of a worded row at the top of
			// the ref list. It is a `Directive.Noop` checkbox, so selecting it flips the pick-commit
			// state in place and stays on this step instead of advancing.
			await quickPick.selectItem(/Choose a Specific Commit/i);

			// Still on the branch step — the toggle modifies it rather than moving past it
			await quickPick.waitForStep({ title: /Rebase/i, placeholder: /Choose a branch/i });

			// Select a branch (with the toggle on, selecting a branch leads to the commit step)
			await quickPick.enterTextAndWaitForItems('feature-1');
			await quickPick.selectItem(/feature-1/i);
			await page.waitForTimeout(ShortTimeout);

			// Should go to commit selection step (because toggle was enabled)
			await quickPick.waitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });

			// Select a commit to rebase onto
			await quickPick.selectItem(/Feature 1 commit/i);

			// Confirm step - title is "Confirm Rebase main onto <sha> (<message>)"
			await quickPick.waitForStep({ title: /Confirm Rebase main onto/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Rebase/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Cherry-pick Flow', () => {
		test('Complete flow with commits: command → branch → commits → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'cherry', {
				title: /Cherry Pick/i,
				placeholder: /Choose a branch/i,
			});

			// Select main branch which has commits ahead of current branch
			// Select feature-1 which should have commits different from main
			await quickPick.enterTextAndWaitForItems('feature-1');
			await quickPick.selectItem(/feature-1/i);

			// Select a commit
			await page.waitForTimeout(ShortTimeout);
			await quickPick.waitForStep({ title: /Cherry Pick/i, placeholder: /Choose commit/i });
			await quickPick.selectItemMulti(/Feature 1 commit/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Cherry Pick/i, placeholder: /Choose commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Cherry Pick/i, placeholder: /Choose a branch/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('No commits to pick flow: command → branch → no commits & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'cherry', {
				title: /Cherry Pick/i,
				placeholder: /Choose a branch/i,
			});

			// Select a branch to pick from - main is currently checked out, so picking from main has no commits
			// Select develop which was branched from main at the same point, so no unique commits
			await quickPick.enterTextAndWaitForItems('develop');
			await quickPick.selectItem(/develop/i);

			// Should show "no commits" placeholder
			await quickPick.waitForStep({ title: /Cherry Pick/i, placeholder: /No pickable commits/i });

			// === REVERSE NAVIGATION ===

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Cherry Pick/i, placeholder: /Choose a branch/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Reset Flow', () => {
		test('Complete flow: command → commit → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'reset', {
				title: /Reset Branch/i,
				placeholder: /Choose a commit/i,
			});

			// Select a commit to reset to
			await quickPick.selectItem(/commit/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Reset Branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commit
			await quickPick.goBackAndWaitForStep({ title: /Reset Branch/i, placeholder: /Choose a commit/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Revert Flow', () => {
		test('Complete flow: command → commits → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'revert', {
				title: /Revert/i,
				placeholder: /Choose commit/i,
			});

			// Select a commit to revert
			await quickPick.selectItemMulti(/commit/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Revert/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → commits
			await quickPick.goBackAndWaitForStep({ title: /Revert/i, placeholder: /Choose commit/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Log/Show/Search Commands', () => {
	test.describe('Log Flow', () => {
		test('Complete flow: command → branch → commits → show & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'log', {
				title: /Commits/i,
				placeholder: /Choose a branch/i,
			});

			// Select a branch
			await quickPick.enterTextAndWaitForItems('main');
			await quickPick.selectItem(/main/i);

			await quickPick.waitForStep({ title: /Commits/i, placeholder: /Choose a commit/i });

			// Ensure items appear
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Select a commit
			await quickPick.selectItem(/commit/i);

			// Show step - title is "Commit <sha> (<message>)" - transitions to show command
			await quickPick.waitForStep({ title: /Commit [a-f0-9]+/i });

			// Verify we're in commands mode by checking for the toggle to files hint
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*files/i.test(item))).toBeTruthy();

			// === REVERSE NAVIGATION ===

			// Back from show → commits
			await quickPick.goBackAndWaitForStep({ title: /Commits/i, placeholder: /Choose a commit/i });

			// Back from commits → branch
			await quickPick.goBackAndWaitForStep({ title: /Commits/i, placeholder: /Choose a branch/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Show Flow', () => {
		test('Complete flow: command → reference input → commit details & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'show', {
				title: /Show/i,
				placeholder: /Enter a reference or commit SHA/i,
			});

			// Enter a reference (HEAD or main) and submit
			await quickPick.enterText('HEAD');
			// The step validates the reference against git before it swaps its `Back`/`Cancel`
			// directives for the resolved commit. Submitting before that lands Enter on the
			// pre-selected `Back` and walks the wizard back to its root menu, so the commit-details
			// step never arrives. Under concurrency that resolve takes ~0.8s, well past the fixed
			// pause inside `enterText`, which is what made this spec flaky (#5775).
			await quickPick.waitForResolvedItems();
			await quickPick.submit();

			// Should show commit details - title is "Commit <sha> (<message>)"
			await quickPick.waitForStep({ title: /Commit [a-f0-9]+/i });

			// Verify we're in actions mode by checking for the toggle to files hint
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => /Click to see.*files/i.test(item))).toBeTruthy();

			// === REVERSE NAVIGATION ===

			// Back from commit details → reference input
			await quickPick.goBackAndWaitForStep({ title: /Show/i, placeholder: /Enter a reference or commit SHA/i });

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Search Flow', () => {
		test('Complete flow: command → search query → results → commit details & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// Enter a search query and submit (search for "Fourth" which should match our test commit)
			await quickPick.enterTextAndSubmit('Fourth');

			// Wait for search results
			await quickPick.waitForStep({ title: /Commit Search/i, placeholder: /.* results for/i });

			// Ensure items appear
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Filter to find a specific commit (avoid stashes which also match "commit")
			await quickPick.enterTextAndWaitForItems('Fourth');
			await quickPick.selectItem(/Fourth commit/i);

			// Should show commit details - title is "Commit <sha> (<message>)"
			await quickPick.waitForStep({ title: /Commit [a-f0-9]+/i });

			// === REVERSE NAVIGATION ===

			// Back from commit details → search results
			await quickPick.goBack();
			// May be at search results or back to search input depending on flow
			const stepIndex = await quickPick.waitForAnyStep([
				{ title: /Commit Search|Searching for/i, placeholder: /.* results for/i },
				{ title: /Commit Search/i, placeholder: /e.g. "Updates dependencies"/i },
			]);

			if (stepIndex === 0) {
				// At search results, go back to search input
				await quickPick.goBackAndWaitForStep({
					title: /Commit Search/i,
					placeholder: /e.g. "Updates dependencies"/i,
				});
			}

			// Now at search input - if there's a query value, first back clears it
			const inputValue = await quickPick.input.inputValue();
			if (inputValue.trim()) {
				// First back clears the query, second back goes to previous step
				await quickPick.goBack();
			}

			// Now at search input with empty query, continue reverse
			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Search operators: verify all search operator options are shown', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// The quick pick list is virtualized, so `getVisibleItems()` only ever reports the rows
			// currently rendered — a single snapshot answers "does this row fit on screen", not "is this
			// operator offered". That distinction stopped being academic when `7ed75990e` grew the list to
			// 11 rows with Search by Committer and Exclude by Message: the tail stopped fitting on the
			// shorter Windsurf window in CI and this spec failed there alone, on its last assertion, while
			// passing everywhere the window happened to be tall enough. Walk the list with the keyboard
			// instead and union what each step renders, which holds at any window height.
			const seen = new Set<string>();
			const collect = async () => {
				for (const item of await quickPick.getVisibleItems()) {
					seen.add(item);
				}
			};

			const offers = (operator: string) => [...seen].some(item => item.includes(operator));

			const operators = [
				'Search by Message',
				'Search by Author',
				'Search by Commit SHA',
				'Search by Reference or Range',
				'Search by Type',
				'Search by File',
				'Search by Changes',
				'Search After Date',
				'Search Before Date',
				// Added by `7ed75990e`; asserted so the list growing again is a deliberate change
				'Search by Committer',
				'Exclude by Message',
			];

			// Bound the walk by a press count and stop once everything expected has been seen. Stopping on
			// "the last press revealed nothing new" instead ends it early: the first presses move the active
			// row within the rows already on screen and reveal nothing, so the walk quits before it ever
			// scrolls — which passes wherever the whole list happens to fit and still misses the tail where
			// it does not.
			await collect();
			for (let press = 0; press < 30 && operators.some(operator => !offers(operator)); press++) {
				await page.keyboard.press('ArrowDown');
				await collect();
			}

			// Check for expected search operators
			expect(offers('Search by Message')).toBeTruthy();
			expect(offers('Search by Author')).toBeTruthy();
			expect(offers('Search by Commit SHA')).toBeTruthy();
			expect(offers('Search by Reference or Range')).toBeTruthy();
			expect(offers('Search by Type')).toBeTruthy();
			expect(offers('Search by File')).toBeTruthy();
			expect(offers('Search by Changes')).toBeTruthy();
			expect(offers('Search After Date')).toBeTruthy();
			expect(offers('Search Before Date')).toBeTruthy();
			expect(offers('Search by Committer')).toBeTruthy();
			expect(offers('Exclude by Message')).toBeTruthy();

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Search with no results: shows appropriate message', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// Search for something that won't exist
			await quickPick.enterTextAndWaitForItems('xyznonexistentquery123456789');
			await page.waitForTimeout(ShortTimeout);
			await quickPick.selectItem(/Search for.*xyznonexistentquery123456789/i);

			// Wait for results - should show "No results"
			await quickPick.waitForStep({ title: /Commit Search/i, placeholder: /No results for|0 results for/i });

			// === REVERSE NAVIGATION ===

			await quickPick.goBack();
			await page.waitForTimeout(ShortTimeout);
			await quickPick.waitForStep({
				title: /Commit Search by Message/i,
				placeholder: /e.g. "Updates dependencies"/i,
			});

			// At search input - if there's a query value, first back clears it
			const inputValue = await quickPick.input.inputValue();
			if (inputValue.trim()) {
				// First back clears the query, second back goes to previous step
				await quickPick.goBack();
			}

			await reverseCommandAndRepo(vscode);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Search by author operator: selecting author operator adds to query', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// Select the "Search by Author" operator
			await quickPick.selectItem(/Search by Author/i);

			// The input should now contain "author:" operator
			await page.waitForTimeout(ShortTimeout / 2);
			const inputValue = await quickPick.input.inputValue();
			expect(inputValue).toContain('author:');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Search by commit SHA operator: selecting SHA operator adds to query', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// Select the "Search by Commit SHA" operator
			await quickPick.selectItem(/Search by Commit SHA/i);

			// The input should now contain "commit:" operator
			await page.waitForTimeout(ShortTimeout / 2);
			const inputValue = await quickPick.input.inputValue();
			expect(inputValue).toContain('commit:');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Back button clears query first before navigating back', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'search', {
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});

			// Enter a search query (but don't submit)
			await quickPick.enterText('test query');
			await page.waitForTimeout(ShortTimeout / 2);

			// Verify query is entered
			let inputValue = await quickPick.input.inputValue();
			expect(inputValue).toBe('test query');

			// Press back - should clear the query, not navigate back
			await quickPick.goBack();
			await page.waitForTimeout(ShortTimeout / 2);

			// Verify we're still on the search step with empty query
			await quickPick.waitForStep({
				title: /Commit Search/i,
				placeholder: /e.g. "Updates dependencies" author:eamodio/i,
			});
			inputValue = await quickPick.input.inputValue();
			expect(inputValue).toBe('');

			// Press back again - now should navigate back (to repo or command)
			await quickPick.goBack();
			const stepIndex = await quickPick.waitForAnyStep([
				{ placeholder: /Choose a repository/ },
				{ placeholder: /Choose a command/ },
			]);

			// Verify we navigated back
			expect(stepIndex).toBeGreaterThanOrEqual(0);

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Status Command', () => {
	test('Complete flow: command → status info & reverse', async ({
		vscode,
		vscode: {
			gitlens: { quickPick },
		},
	}) => {
		await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'status', { title: /Status/i });

		// Status step shows repository status information
		// Verify items are shown (branch info, changed files, etc.)
		await quickPick.waitForItems(ShortTimeout);
		const count = await quickPick.countItems();
		expect(count).toBeGreaterThan(0);

		// Verify status shows branch information (main branch)
		const items = await quickPick.getVisibleItems();
		expect(items.some(item => /main/i.test(item))).toBeTruthy();

		// === REVERSE NAVIGATION ===

		await reverseCommandAndRepo(vscode);

		await quickPick.cancel();
		expect(await quickPick.isVisible()).toBeFalsy();
	});
});

test.describe('Quick Wizard — Worktree Commands', () => {
	// Enable Pro features for all worktree tests since worktrees are a Pro feature
	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.startSubscriptionSimulation();
	});
	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation();
	});

	test.describe('Worktree Create Flow', () => {
		test('Create from non-checked-out branch: command → branch picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select a non-checked-out branch (feature-2 is not checked out and has no worktree)
			await quickPick.enterTextAndWaitForItems('feature-2');
			await quickPick.selectItem(/feature-2/i);

			// Should go directly to confirm step (no branch name input needed)
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// Verify the confirm options are shown
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes('Create Worktree from Branch'))).toBeTruthy();

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch picker
			await quickPick.goBackAndWaitForStep({ title: /Create Worktree/i, placeholder: /Choose a branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Create from checked-out branch (current branch): command → branch picker → branch name input → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select the current checked-out branch (main) - this triggers the "create new branch" flow
			// because you can't have two worktrees for the same branch
			await quickPick.enterTextAndWaitForItems('main');
			await quickPick.selectItem(/^\s*main\s/i);

			// Should show branch name input step (since main is already checked out)
			await quickPick.waitForStep({
				title: /Create Worktree and New Branch from main/i,
				placeholder: /Branch name/i,
			});

			// Enter a new branch name
			await quickPick.enterTextAndSubmit('new-worktree-branch');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*new-worktree-branch/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch name input
			await quickPick.goBackAndWaitForStep({
				title: /Create Worktree and New Branch from main/i,
				placeholder: /Branch name/i,
			});

			// Back from branch name input → branch picker
			await quickPick.goBackAndWaitForStep({ title: /Create Worktree/i, placeholder: /Choose a branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Create from branch with existing worktree: command → branch picker → branch name input & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select the branch that already has a worktree (feature-with-worktree)
			// This should also require creating a new branch
			await quickPick.enterTextAndWaitForItems('feature-with-worktree');
			await quickPick.selectItem(/feature-with-worktree/i);

			// Should show branch name input step (since the branch already has a worktree)
			await quickPick.waitForStep({
				title: /Create Worktree and New Branch from feature-with-worktree/i,
				placeholder: /Branch name/i,
			});

			// Enter a new branch name
			await quickPick.enterTextAndSubmit('new-worktree-branch');

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Create Worktree/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch name input
			await quickPick.goBackAndWaitForStep({
				title: /Create Worktree and New Branch from feature-with-worktree/i,
				placeholder: /Branch name/i,
			});

			// Back from branch name input → branch picker
			await quickPick.goBackAndWaitForStep({ title: /Create Worktree/i, placeholder: /Choose a branch/i });

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Cancelling Specific Folder picker returns to confirm', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select a non-checked-out branch to get to confirm step quickly
			await quickPick.enterTextAndWaitForItems('feature-2');
			await quickPick.selectItem(/feature-2/i);

			// Wait for confirm step
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// Select "Specific Folder..." option
			await quickPick.selectItem(/Specific Folder/i);

			// The folder picker dialog should appear - press Escape to cancel it
			await page.waitForTimeout(ShortTimeout);
			await page.keyboard.press('Escape');

			// Should return to confirm step after escaping folder picker
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch picker
			await quickPick.goBackAndWaitForStep({ title: /Create Worktree/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Cancelling Root Folder picker returns to confirm', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select a non-checked-out branch to get to confirm step quickly
			await quickPick.enterTextAndWaitForItems('feature-2');
			await quickPick.selectItem(/feature-2/i);

			// Wait for confirm step
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// Select "Root Folder..." option
			await quickPick.selectItem(/Root Folder/i);

			// The folder picker dialog should appear - press Escape to cancel it
			await page.waitForTimeout(ShortTimeout);
			await page.keyboard.press('Escape');

			// Should return to confirm step after escaping folder picker
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → branch picker
			await quickPick.goBackAndWaitForStep({ title: /Create Worktree/i, placeholder: /Choose a branch/i });

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		// This test must run LAST in the Worktree Create Flow section because it actually creates a worktree
		test('After Creating: the open choice folds into the action row and is applied on create', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
				page,
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'create', {
				title: /Create Worktree/i,
				placeholder: /Choose a branch/i,
			});

			// Select a non-checked-out branch (feature-2 has no worktree yet)
			await quickPick.enterTextAndWaitForItems('feature-2');
			await quickPick.selectItem(/feature-2/i);

			// Should go directly to confirm step (no branch name input needed)
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// `b52976a1c` moved the open decision into this confirm as an `After Creating` radio group
			// bound two-way to `worktrees.openAfterCreate` — the setting seeds the radios and picking a
			// radio writes back to it — so there is no separate open prompt after creation any more. The
			// choice is visible up front and folded into the action row's detail.
			//
			// This confirm is the longest in the suite — action row, two Location rows, two separators and
			// four radios — so the tail sits below the fold on a short window and the list is virtualized.
			// Collect by walking it rather than trusting one `getVisibleItems()` snapshot, the same way the
			// search-operator spec does; a snapshot here would go missing exactly on the shorter forks.
			const rows = new Set<string>();
			const collect = async () => {
				for (const item of await quickPick.getVisibleItems()) {
					rows.add(item);
				}
			};
			const shows = (text: string) => [...rows].some(item => item.includes(text));
			// Bounded by a press count, not by "nothing new appeared" — the early presses move the active
			// row within what is already on screen, so a no-growth test stops the walk before it scrolls.
			// The direction is a parameter because the caller knows where the active row is: walking away
			// from it reaches the far end through wrap-around, which happens to work but leaves the spec
			// resting on list-wrapping semantics it never states.
			const walk = async (expected: string[], direction: 'ArrowDown' | 'ArrowUp' = 'ArrowDown') => {
				rows.clear();
				await collect();
				for (let press = 0; press < 30 && expected.some(text => !shows(text)); press++) {
					await page.keyboard.press(direction);
					await collect();
				}
			};

			await walk([
				'Open in New Window',
				'Open in Current Window',
				'Add to Workspace',
				"Don't Open",
				'Will create worktree',
			]);
			expect(shows('Open in New Window')).toBeTruthy();
			expect(shows('Open in Current Window')).toBeTruthy();
			expect(shows('Add to Workspace')).toBeTruthy();
			expect(shows("Don't Open")).toBeTruthy();

			// The radio choice folds into the action row's detail -- asserted via explicit selection so
			// the spec does not depend on which choice the setting seeds (radios write through to it)
			await quickPick.selectItem(/^Open in Current Window/);
			rows.clear();
			await collect();
			expect(shows('Will create worktree')).toBeTruthy();
			expect(shows('switch this window to it')).toBeTruthy();

			// Choosing "Don't Open" is a `Directive.Noop` radio: it stays on this step and rewrites the
			// action row, dropping the open clause.
			await quickPick.selectItem(/^Don't Open/);
			await quickPick.waitForStep({ title: /Confirm Create Worktree.*feature-2/i });

			// Every open mode appends a ", then …" clause to the action row — newWindow says "then open it
			// in a new window", currentWindow "then switch this window to it", addToWorkspace "then add it
			// to this workspace". Assert the clause is gone entirely rather than just the newWindow wording:
			// the `vscode` fixture is worker-scoped, so creating with either of the other two selected would
			// move this window out from under every spec that follows.
			// Selecting a radio leaves the active row near the bottom of the list, so walk back up: the
			// action row is the first row, and it has to be on screen both to be read here and to be
			// clicked below — `selectItem` only matches rows the virtualized list has rendered.
			await walk(['Will create worktree'], 'ArrowUp');
			const actionRow = [...rows].find(item => item.includes('Will create worktree'));
			expect(actionRow).toBeDefined();
			expect(actionRow).not.toContain(', then');

			// Create the worktree. With "Don't Open" selected the wizard finishes here rather than
			// handing off to a follow-up prompt.
			await quickPick.selectItem(/^Create Worktree from Branch/);

			await quickPick.waitForHidden();
			expect(await quickPick.isVisible()).toBeFalsy();

			// `waitForHidden` alone is also satisfied when the create *fails* — on a CI retry the branch
			// already has a worktree, `worktrees.create` throws and the quick pick closes just the same,
			// which would leave the spec green while proving nothing. Observe the worktree through the
			// wizard that lists them, so the name ("applied on create") stays honest.
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'open', {
				title: /Open Worktree|Worktree/i,
				placeholder: /Choose worktree/i,
			});
			await quickPick.waitForItems(ShortTimeout);
			expect((await quickPick.getVisibleItems()).some(item => item.includes('feature-2'))).toBeTruthy();

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Worktree Open Flow', () => {
		test('Complete flow: command → subcommand → worktree picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'open', {
				title: /Open Worktree|Worktree/i,
				placeholder: /Choose worktree/i,
			});

			// Verify worktrees are shown
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Select a worktree (the one we created in setup: feature-with-worktree)
			await quickPick.selectItem(/feature-with-worktree/i);

			// Confirm step with open options
			await quickPick.waitForStep({ title: /Open Worktree.*feature-with-worktree|Confirm.*Open.*Worktree/i });

			// Verify confirm options are shown
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes('Open Worktree'))).toBeTruthy();
			expect(items.some(item => item.includes('New Window'))).toBeTruthy();
			expect(items.some(item => item.includes('Add Worktree to Workspace'))).toBeTruthy();
			expect(items.some(item => item.includes('Reveal in File Explorer'))).toBeTruthy();

			// === REVERSE NAVIGATION ===

			// Back from confirm → worktree picker
			await quickPick.goBackAndWaitForStep({ title: /Open Worktree|Worktree/i, placeholder: /Choose worktree/i });

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Confirm options: Open in current window, new window, add to workspace, reveal in explorer', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'open', {
				title: /Open Worktree|Worktree/i,
				placeholder: /Choose worktree/i,
			});

			// Select a worktree
			await quickPick.waitForItems(ShortTimeout);
			await quickPick.selectItem(/feature-with-worktree/i);

			// Wait for confirm step
			await quickPick.waitForStep({ title: /Open Worktree.*feature-with-worktree|Confirm.*Open.*Worktree/i });

			// Verify all expected options are present
			// Note: getVisibleItems() returns all text content including descriptions
			const items = await quickPick.getVisibleItems();
			const hasOpenWorktree = items.some(item => item.includes('open the worktree in the current window'));
			const hasNewWindow = items.some(item => item.includes('New Window'));
			const hasAddToWorkspace = items.some(item => item.includes('Add Worktree to Workspace'));
			const hasRevealExplorer = items.some(item => item.includes('Reveal in File Explorer'));

			expect(hasOpenWorktree).toBeTruthy();
			expect(hasNewWindow).toBeTruthy();
			expect(hasAddToWorkspace).toBeTruthy();
			expect(hasRevealExplorer).toBeTruthy();

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Worktree Delete Flow', () => {
		test('Complete flow: command → subcommand → pick worktrees → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'delete', {
				title: /Delete Worktree/i,
				placeholder: /Choose worktrees to delete/i,
			});

			// Verify worktrees are shown
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Select a worktree to delete (the one we created in setup: feature-with-worktree)
			await quickPick.enterTextAndWaitForItems('feature-with-worktree');
			await quickPick.selectItemMulti(/feature-with-worktree/i);

			// Confirm step
			await quickPick.waitForStep({ title: /Confirm Delete Worktree/i });

			// === REVERSE NAVIGATION ===

			// Back from confirm → worktree picker
			await quickPick.goBackAndWaitForStep({ title: /Delete Worktree/i, placeholder: /Choose worktree/i });

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});

		test('Confirm options: the Force and Delete Branch toggles fold into the action row', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'delete', {
				title: /Delete Worktree/i,
				placeholder: /Choose worktrees to delete/i,
			});

			// Select a worktree
			await quickPick.waitForItems(ShortTimeout);
			await quickPick.selectItemMulti(/feature-with-worktree/i);

			// Wait for confirm step
			await quickPick.waitForStep({ title: /Confirm Delete Worktree/i });

			// `e216d7553` converted this confirm to the modes-plus-toggles grammar. Where there were four
			// fixed rows (Delete / Force Delete / Delete with Branch / Force Delete with Branch) there is
			// now a single action row whose label and detail fold in the `Force` and `Delete Branch`
			// toggles, so the combinations are asserted by flipping them rather than by looking for four
			// labels. Toggles are `Directive.Noop`: selecting one re-renders this step instead of
			// advancing, and nothing is deleted unless the action row itself is selected — which this
			// spec deliberately never does.
			//
			// Match the toggles on their details rather than their labels. `Force` renders as
			// `$(warning) Force` once checked, so its text stops starting with "Force" — while the action
			// row starts with "Force Delete Worktree" in exactly that state. A `/^Force/` selector points
			// at the toggle in one state and at the action row in the other, and the action row is one
			// click from deleting a worktree and its branch. The details are unique and state-independent.
			const forceToggle = 'Delete even with uncommitted changes';
			// A regex here because the wording is singular or plural with the number of worktrees picked
			const deleteBranchToggle = /Also delete the .* checked out in the/;

			// Note: getVisibleItems() returns all text content including descriptions
			let items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes('Delete Worktree') && item.includes('Will delete'))).toBeTruthy();
			expect(items.some(item => item.includes(forceToggle))).toBeTruthy();
			expect(items.some(item => deleteBranchToggle.test(item))).toBeTruthy();

			// Force folds into the action row, which restates itself as a forcible delete
			await quickPick.selectItem(forceToggle);
			items = await quickPick.getVisibleItems();
			expect(
				items.some(item => item.includes('Force Delete Worktree') && item.includes('Will forcibly delete')),
			).toBeTruthy();

			// Delete Branch folds in as well — the branch shows up in the detail, not in the label
			await quickPick.selectItem(deleteBranchToggle);
			items = await quickPick.getVisibleItems();
			expect(
				items.some(item => item.includes('Force Delete Worktree') && item.includes('along with its branch')),
			).toBeTruthy();

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});

	test.describe('Worktree Copy Changes Flow', () => {
		test('Complete flow: command → subcommand → worktree picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'copy-changes', {
				title: /Copy.*Changes to Worktree/i,
				placeholder: /Choose a worktree to copy/i,
			});

			// Verify worktrees are shown
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			try {
				// Create uncommitted changes BEFORE selecting worktree
				// The diff is checked after worktree selection, so changes must exist at that point
				await git.createFile('test-file.txt', 'modified content for copy changes test');

				// Select a target worktree
				await quickPick.selectItem(/feature-with-worktree/i);

				// Wait for confirm step (we have uncommitted changes)
				await quickPick.waitForStep({ title: /Confirm Copy.*Changes/i });

				// Verify confirm options
				const items = await quickPick.getVisibleItems();
				expect(items.some(item => item.includes('Copy'))).toBeTruthy();

				// === REVERSE NAVIGATION ===
				await quickPick.goBackAndWaitForStep({
					title: /Copy.*Changes to Worktree/i,
					placeholder: /Choose a worktree/i,
				});

				await reverseCommandSubcommandAndRepo(vscode, 'worktree');

				await quickPick.cancel();
				expect(await quickPick.isVisible()).toBeFalsy();
			} finally {
				// Clean up uncommitted changes
				await git.reset('HEAD', 'hard');
			}
		});

		test('Complete flow without any changes: command → subcommand → worktree picker → confirm & reverse', async ({
			vscode,
			vscode: {
				gitlens: { quickPick },
			},
		}) => {
			await selectCommandSubcommandAndWaitForStepWithOptionalRepo(vscode, 'worktree', 'copy-changes', {
				title: /Copy.*Changes to Worktree/i,
				placeholder: /Choose a worktree to copy/i,
			});

			// Verify worktrees are shown
			await quickPick.waitForItems(ShortTimeout);
			const count = await quickPick.countItems();
			expect(count).toBeGreaterThan(0);

			// Select a target worktree
			await quickPick.selectItem(/feature-with-worktree/i);

			// Wait for confirm step (we have uncommitted changes)
			await quickPick.waitForStep({ title: /Confirm Copy.*Changes/i });

			// Verify confirm options
			const items = await quickPick.getVisibleItems();
			expect(items.some(item => item.includes('OK'))).toBeTruthy();

			// === REVERSE NAVIGATION ===
			await quickPick.goBackAndWaitForStep({
				title: /Copy.*Changes to Worktree/i,
				placeholder: /Choose a worktree/i,
			});

			await reverseCommandSubcommandAndRepo(vscode, 'worktree');

			await quickPick.cancel();
			expect(await quickPick.isVisible()).toBeFalsy();
		});
	});
});

test.describe('Quick Wizard — Co-Authors Command', () => {
	test('Complete flow: command → contributors picker & reverse', async ({
		vscode,
		vscode: {
			gitlens: { quickPick },
		},
	}) => {
		await selectCommandAndWaitForStepWithOptionalRepo(vscode, 'co-author', { title: /Add Co-Author/i });

		// === REVERSE NAVIGATION ===

		await reverseCommandAndRepo(vscode);

		await quickPick.cancel();
		expect(await quickPick.isVisible()).toBeFalsy();
	});
});

test.describe('Quick Wizard — Direct Command Access', () => {
	test.describe('Branch Direct Commands', () => {
		test('Direct branch create command opens at create step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'branch.create', { title: /Create Branch/i });
		});

		test('Direct branch delete command opens at delete step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'branch.delete', { title: /Delete Branch/i });
		});

		test('Direct branch rename command opens at rename step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'branch.rename', { title: /Rename Branch/i });
		});
	});

	test.describe('Switch Direct Commands', () => {
		test('Direct switch command opens at switch step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'switch', { title: /Switch/i });
		});
	});

	test.describe('Tag Direct Commands', () => {
		test('Direct tag create command opens at create step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'tag.create', { title: /Create Tag/i });
		});

		test('Direct tag delete command opens at delete step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'tag.delete', { title: /Delete Tag/i });
		});
	});

	test.describe('Stash Direct Commands', () => {
		test('Direct stash push command opens at push step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'stash.push', { title: /Stash/i });
		});

		test('Direct stash list command opens at list step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'stash.list', { title: /Stash/i });
		});

		test('Direct stash pop command opens at pop step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'stash.pop', { title: /Stash/i });
		});

		test('Direct stash drop command opens at drop step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'stash.drop', { title: /Stash/i });
		});

		test('Direct stash rename command opens at rename step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'stash.rename', { title: /Stash/i });
		});
	});

	test.describe('Remote Direct Commands', () => {
		test('Direct remote add command opens at add step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'remote.add', { title: /Remote/i });
		});

		test('Direct remote prune command opens at prune step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'remote.prune', { title: /Remote/i });
		});

		test('Direct remote remove command opens at remove step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'remote.remove', { title: /Remote/i });
		});
	});

	test.describe('Merge/Rebase/Cherry-pick/Reset/Revert Direct Commands', () => {
		test('Direct merge command opens at merge step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'merge', { title: /Merge/i });
		});

		test('Direct rebase command opens at rebase step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'rebase', { title: /Rebase/i });
		});

		test('Direct cherry-pick command opens at cherry-pick step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'cherryPick', { title: /Cherry Pick/i });
		});

		test('Direct reset command opens at reset step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'reset', { title: /Reset/i });
		});

		test('Direct revert command opens at revert step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'revert', { title: /Revert/i });
		});
	});

	test.describe('Worktree Direct Commands', () => {
		test('Direct worktree create command opens at create step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'worktree.create', { title: /Create Worktree|Worktree/i });
		});

		test('Direct worktree open command opens at open step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'worktree.open', { title: /Open Worktree|Worktree/i });
		});

		test('Direct worktree delete command opens at delete step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'worktree.delete', { title: /Delete Worktree|Worktree/i });
		});
	});

	test.describe('Show/Status Direct Commands', () => {
		test('Direct show command opens at show step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'show', { title: /Show/i });
		});

		test('Direct status command opens at status step', async ({ vscode }) => {
			await testDirectGitCommand(vscode.gitlens, 'status', { title: /Status/i });
		});
	});
});
