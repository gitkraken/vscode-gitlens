import * as fs from 'node:fs';
import * as path from 'node:path';
import * as process from 'node:process';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import type { RebaseEditorContent } from '../pageObjects/gitlens/rebaseEditor.js';
import { MaxTimeout } from '../timeouts.js';

/** SHA of the initial commit - captured during repo setup */
let initialCommitSha: string;
/** Git fixture for the test repository */
let git: GitFixture;

// Configure vscodeOptions with setup callback to create test repo
const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			userSettings: {
				'gitlens.mode.active': false,
				'gitlens.graph.autorefresh.enabled': false,
				'gitlens.views.repositories.autoRefresh': false,
			},
			setup: async () => {
				const repoDir = await createTmpDir();
				git = new GitFixture(repoDir);
				await git.init();
				// Capture initial commit SHA for reset
				initialCommitSha = await git.getShortSha('HEAD');
				// Create test commits
				await git.commit('Commit A', 'a.txt', 'content a');
				await git.commit('Commit B', 'b.txt', 'content b');
				await git.commit('Commit C', 'c.txt', 'content c');
				await git.commit('Commit D', 'd.txt', 'content d');
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

type RebaseContext = ReturnType<GitFixture['startRebaseInteractiveWithWaitEditor']>;

/** Store the current rebase context for cleanup */
let currentRebaseContext: RebaseContext | null = null;

/** Store the ongoing cleanup promise to prevent race conditions */
let ongoingCleanup: Promise<void> | null = null;

// KEEP: well below the test timeout — Playwright charges the teardown to the test
const teardownRebaseTimeout = 5000;

async function openRebaseEditor(
	vscode: VSCodeInstance,
	options?: { rebaseMerges?: boolean; updateRefs?: boolean },
): Promise<{ editor: RebaseEditorContent; rebase: RebaseContext }> {
	const rebase = git.startRebaseInteractiveWithWaitEditor(initialCommitSha, options);
	currentRebaseContext = rebase;
	// KEEP: git can exit before the test awaits it, and an unhandled rejection fails the whole worker
	rebase.rebasePromise.catch(() => {});

	const editor = await vscode.gitlens.rebaseEditor.open(await rebase.waitForTodoFile());
	return { editor: editor, rebase: rebase };
}

async function expectRebaseOutcome(rebase: RebaseContext, expected: 'completed' | 'failed'): Promise<void> {
	let outcome = 'running';
	rebase.rebasePromise.then(
		() => (outcome = 'completed'),
		() => (outcome = 'failed'),
	);
	await expect
		.poll(() => outcome, { message: 'outcome of the git rebase process', timeout: MaxTimeout * 3 })
		.toBe(expected);
}

async function standardSetup({ vscode: _vscode }: { vscode: VSCodeInstance }) {
	// Clear any lingering rebase context from previous test
	currentRebaseContext = null;

	// Wait for any ongoing cleanup from previous test to complete
	if (ongoingCleanup) {
		await ongoingCleanup;
		ongoingCleanup = null;
	}

	// Clean up any rebase state from previous test
	await git.cleanupRebaseState();

	// Reset to initial commit instead of wiping the repo
	// This avoids triggering VS Code's git watcher and prevents lock conflicts
	await git.reset(initialCommitSha, 'hard');
	await git.clean();

	// Delete test branches if they exist (ignore errors if they don't)
	for (const branch of ['feature-a', 'feature-b', 'merge-feature']) {
		try {
			await git.deleteBranch(branch);
		} catch {}
	}

	// Create test commits
	await git.commit('Commit A', 'a.txt', 'content a');
	await git.branch('feature-a');
	await git.commit('Commit B', 'b.txt', 'content b');
	await git.branch('feature-b');
	await git.commit('Commit C', 'c.txt', 'content c');
	await git.commit('Commit D', 'd.txt', 'content d');
}

async function standardTeardown({ vscode }: { vscode: VSCodeInstance }) {
	const { gitlens } = vscode;

	// Store the cleanup promise so next setup can wait for it
	ongoingCleanup = (async () => {
		let exited = true;
		// Signal any running wait editor to exit (if it was started)
		if (currentRebaseContext) {
			// Try to signal abort (this requires waitForTodoFile to have been called)
			await currentRebaseContext.signalEditorAbort().catch(() => {
				// If signaling fails, we'll reinitialize in setup anyway
			});
			const { rebasePromise } = currentRebaseContext;
			currentRebaseContext = null;
			exited = await Promise.race([
				rebasePromise.then(
					() => true,
					() => true,
				),
				new Promise<boolean>(resolve => setTimeout(resolve, teardownRebaseTimeout, false)),
			]);
		}

		// Close all editors to clean up UI state
		await gitlens.closeAllEditors();

		// KEEP: fail here — a git process still running fights the next test's setup over the same `.git`
		if (!exited) {
			throw new Error(`git rebase was still running ${teardownRebaseTimeout}ms after the teardown aborted it`);
		}
	})();

	// Wait for cleanup to complete before returning
	await ongoingCleanup;
}

test.describe('Editor — Core', () => {
	test.describe.configure({ mode: 'serial' });
	// Above the config's `actionTimeout` (30s), deliberately. When the two are equal a stuck action can
	// never report its own timeout: the test's budget expires at the same moment, so the failure arrives
	// as a bare "Test timeout" naming nothing and the page is torn down before `error-context.md` can
	// capture a snapshot — which is exactly how the abort spec failed on Windsurf, undiagnosably. With
	// room to spare the action's own timeout fires first and names the locator. Matches `Execute rebase`.
	test.setTimeout(60000);

	test.describe('Start & Abort', () => {
		test.beforeEach(standardSetup);
		test.afterEach(standardTeardown);

		test('aborts interactive rebase and restores state', async ({ vscode }) => {
			const originalHead = await git.getShortSha('HEAD');
			const originalBranch = await git.getCurrentBranch();

			const { editor, rebase } = await openRebaseEditor(vscode);
			await vscode.gitlens.rebaseEditor.abort(editor);
			await expectRebaseOutcome(rebase, 'failed');

			expect(fs.existsSync(path.join(git.repoPath, '.git', 'rebase-merge'))).toBe(false);
			expect(await git.getShortSha('HEAD')).toBe(originalHead);
			expect(await git.getCurrentBranch()).toBe(originalBranch);
		});
	});

	test.describe('Action changes', () => {
		test.beforeEach(standardSetup);
		test.afterEach(standardTeardown);

		test('changes commit actions using keyboard shortcuts', async ({ vscode }) => {
			const { page } = vscode;
			const { editor } = await openRebaseEditor(vscode);

			await editor.select('Commit C');
			await page.keyboard.press('s');
			await expect(editor.action('Commit C')).toHaveAttribute('value', 'squash', { timeout: MaxTimeout });

			await editor.select('Commit B', 'Commit A');
			await page.keyboard.press('d');
			await expect(editor.action('Commit B')).toHaveAttribute('value', 'drop', { timeout: MaxTimeout });
			await expect(editor.action('Commit A')).toHaveAttribute('value', 'drop', { timeout: MaxTimeout });
		});

		test('prevents squashing the root commit', async ({ vscode }) => {
			const { page } = vscode;
			const { editor } = await openRebaseEditor(vscode);

			await editor.select('Commit A');
			await page.keyboard.press('s');

			// KEEP: a later key that does take effect proves the first one was handled
			await editor.select('Commit B');
			await page.keyboard.press('e');
			await expect(editor.action('Commit B')).toHaveAttribute('value', 'edit', { timeout: MaxTimeout });

			// KEEP: read once — a retrying check would pass after a wrong squash is reverted
			expect(await editor.action('Commit A').getAttribute('value')).toBe('pick');
			await vscode.gitlens.rebaseEditor.expectTodo([
				'pick Commit A',
				'edit Commit B',
				'pick Commit C',
				'pick Commit D',
			]);
		});

		test('prevents squashing the root commit during bulk update', async ({ vscode }) => {
			const { page } = vscode;
			const { editor } = await openRebaseEditor(vscode);

			await editor.select('Commit A', 'Commit D');
			await page.keyboard.press('s');
			await expect(editor.action('Commit D')).toHaveAttribute('value', 'squash', { timeout: MaxTimeout });

			// KEEP: read once — a retrying check would pass after a wrong squash is reverted
			expect(await editor.action('Commit A').getAttribute('value')).toBe('pick');
		});
	});

	test.describe('Commit Reordering', () => {
		test.beforeEach(standardSetup);
		test.afterEach(standardTeardown);

		test('reorders single commit using keyboard shortcuts', async ({ vscode }) => {
			const { page } = vscode;
			const { editor } = await openRebaseEditor(vscode);
			await editor.expectOrder(['Commit D', 'Commit C', 'Commit B', 'Commit A']);

			await editor.select('Commit D');
			await page.keyboard.press('Alt+ArrowDown');
			await editor.expectOrder(['Commit C', 'Commit D', 'Commit B', 'Commit A']);

			await editor.select('Commit D');
			await page.keyboard.press('Alt+ArrowUp');
			await editor.expectOrder(['Commit D', 'Commit C', 'Commit B', 'Commit A']);
		});

		test('reorders multiple commits using keyboard shortcuts', async ({ vscode }) => {
			const { page } = vscode;
			const { editor } = await openRebaseEditor(vscode);
			await editor.expectOrder(['Commit D', 'Commit C', 'Commit B', 'Commit A']);

			await editor.select('Commit C', 'Commit B');
			await page.keyboard.press('Alt+ArrowDown');
			await editor.expectOrder(['Commit D', 'Commit A', 'Commit C', 'Commit B']);

			await editor.select('Commit C', 'Commit B');
			await page.keyboard.press('Alt+ArrowUp');
			await editor.expectOrder(['Commit D', 'Commit C', 'Commit B', 'Commit A']);
		});
	});

	test.describe('Accessibility', () => {
		test.beforeEach(standardSetup);
		test.afterEach(standardTeardown);

		test('provides proper ARIA labels and roles for screen readers', async ({ vscode }) => {
			const { editor } = await openRebaseEditor(vscode);

			await expect(editor.list).toHaveAttribute('role', 'list', { timeout: MaxTimeout });

			await expect(editor.firstRow).toBeVisible({ timeout: MaxTimeout });
			await expect(editor.firstRow).toHaveAttribute('aria-label', /^pick, Commit D, [0-9a-f]{7}$/, {
				timeout: MaxTimeout,
			});
		});
	});

	test.describe('Execute rebase', () => {
		// Needs extra headroom, and Playwright charges the hooks to the test: `standardSetup` runs 10+
		// git commands (~12s under 8-worker load), the body runs a full rebase flow, and
		// `standardTeardown` then waits for that rebase to exit. At 45s a loaded machine ran out
		// mid-rebase; actions are bounded globally now, so a stuck one names itself well inside this.
		test.setTimeout(60000);
		test.beforeEach(standardSetup);
		test.afterEach(standardTeardown);

		test('completes rebase after dropping a commit', async ({ vscode }) => {
			const { page } = vscode;
			const originalHead = await git.getShortSha('HEAD');
			const { editor, rebase } = await openRebaseEditor(vscode);

			await editor.select('Commit D');
			await page.keyboard.press('d');
			await expect(editor.action('Commit D')).toHaveAttribute('value', 'drop', { timeout: MaxTimeout });
			await vscode.gitlens.rebaseEditor.expectTodo([
				'pick Commit A',
				'pick Commit B',
				'pick Commit C',
				'drop Commit D',
			]);

			await vscode.gitlens.rebaseEditor.start(editor);
			await rebase.signalEditorDone();
			await expectRebaseOutcome(rebase, 'completed');

			expect(await git.getShortSha('HEAD')).not.toBe(originalHead);
			expect(await git.getCommitMessage('HEAD')).toBe('Commit C');
			await expect(vscode.gitlens.rebaseEditor.tab).toBeHidden({ timeout: MaxTimeout });
		});

		test('squashes commits using fixup and drops unwanted commits', async ({ vscode }) => {
			const { page } = vscode;
			const { editor, rebase } = await openRebaseEditor(vscode);

			await editor.select('Commit D');
			await page.keyboard.press('d');
			await expect(editor.action('Commit D')).toHaveAttribute('value', 'drop', { timeout: MaxTimeout });

			// Fixup "Commit C" - merges into "Commit B"
			await editor.select('Commit C');
			await page.keyboard.press('f');
			await expect(editor.action('Commit C')).toHaveAttribute('value', 'fixup', { timeout: MaxTimeout });
			await vscode.gitlens.rebaseEditor.expectTodo([
				'pick Commit A',
				'pick Commit B',
				'fixup Commit C',
				'drop Commit D',
			]);

			await vscode.gitlens.rebaseEditor.start(editor);
			await rebase.signalEditorDone();
			await expectRebaseOutcome(rebase, 'completed');

			// Verify HEAD is "Commit B" (which now contains C's changes)
			expect(await git.getCommitMessage('HEAD')).toBe('Commit B');
			expect(await git.getCommitMessage('HEAD^')).toBe('Commit A');
			expect(fs.existsSync(path.join(git.repoPath, 'd.txt'))).toBe(false);
			expect(fs.existsSync(path.join(git.repoPath, 'c.txt'))).toBe(true);
		});
	});

	test.describe('Drag and drop', () => {
		test.skip('reorders entries via drag and drop', async ({ vscode: _vscode }) => {
			// Skipping drag and drop tests due to issues with drag events in webview iframes
			// The drag events are not being properly dispatched through the nested iframe structure
		});

		// Skipping drag and drop tests due to issues with drag events in webview iframes
		// The drag events are not being properly dispatched through the nested iframe structure
		test.afterEach(standardTeardown);
	});
});

/**
 * Tests for update-ref handling during interactive rebase.
 * When using --update-refs, branches pointing to rebased commits get update-ref entries
 * that must follow their commits when reordered.
 */
test.describe('Editor — Update Refs', () => {
	test.describe.configure({ mode: 'serial' });
	test.beforeEach(standardSetup);
	test.afterEach(standardTeardown);

	test('displays update-ref badges on commits with branches', async ({ vscode }) => {
		const { editor } = await openRebaseEditor(vscode, { updateRefs: true });

		await expect(editor.updateRefBadges).toHaveCount(2, { timeout: MaxTimeout });
		// Commit A should have feature-a badge, Commit B should have feature-b badge
		await expect(editor.updateRefBadge('Commit A')).toContainText('feature-a', { timeout: MaxTimeout });
		await expect(editor.updateRefBadge('Commit B')).toContainText('feature-b', { timeout: MaxTimeout });
	});

	test('update-refs follow their commit when moved via keyboard', async ({ vscode }) => {
		const { page } = vscode;
		const { editor } = await openRebaseEditor(vscode, { updateRefs: true });

		await vscode.gitlens.rebaseEditor.expectTodo([
			'pick Commit A',
			'update-ref refs/heads/feature-a',
			'pick Commit B',
			'update-ref refs/heads/feature-b',
			'pick Commit C',
			'pick Commit D',
		]);

		await editor.select('Commit B');
		await page.keyboard.press('Alt+ArrowUp');

		await vscode.gitlens.rebaseEditor.expectTodo([
			'pick Commit A',
			'update-ref refs/heads/feature-a',
			'pick Commit C',
			'pick Commit B',
			'update-ref refs/heads/feature-b',
			'pick Commit D',
		]);
	});
});

test.describe('Editor — Rebase Merges', () => {
	test.describe.configure({ mode: 'serial' });
	test.beforeEach(standardSetup);
	test.afterEach(standardTeardown);

	test('allows full editing for --rebase-merges on linear history (no merge commits)', async ({ vscode }) => {
		const { page } = vscode;
		const { editor } = await openRebaseEditor(vscode, { rebaseMerges: true });
		await editor.expectOrder(['Commit D', 'Commit C', 'Commit B', 'Commit A']);

		// Verify NO preserves-merges banner (linear history should be fully editable)
		await expect(editor.preservesMergesBanner).toBeHidden({ timeout: MaxTimeout });

		await editor.select('Commit D');
		await page.keyboard.press('Alt+ArrowDown');
		await editor.expectOrder(['Commit C', 'Commit D', 'Commit B', 'Commit A']);
	});

	test('disables reordering but allows action changes for --rebase-merges with merge commits', async ({ vscode }) => {
		const { page } = vscode;

		// Get current branch name (could be main or master depending on git config)
		const mainBranch = await git.getCurrentBranch();

		// Create a feature branch from Commit A, add a commit, then merge back
		await git.checkout('feature-a'); // At Commit A
		await git.checkout('merge-feature', true); // Create new branch for the merge
		await git.commit('Feature commit', 'feature.txt', 'feature content');

		// Go back to main branch (at Commit D) and merge
		await git.checkout(mainBranch);
		await git.merge('merge-feature', 'Merge merge-feature', { noFF: true });

		const { editor } = await openRebaseEditor(vscode, { rebaseMerges: true });
		const banner = editor.preservesMergesBanner;
		await expect(banner).toBeVisible({ timeout: MaxTimeout });
		await expect(banner).toContainText('merge commits', { timeout: MaxTimeout });
		await expect(banner).toContainText('Reordering is disabled', { timeout: MaxTimeout });

		await editor.select('Commit D');
		await page.keyboard.press('d');
		await expect(editor.action('Commit D')).toHaveAttribute('value', 'drop', { timeout: MaxTimeout });

		const order = ['Commit D', 'Commit C', 'Commit B', 'Feature commit', 'Commit A'];
		await editor.expectOrder(order);

		await editor.select('Commit C');
		await page.keyboard.press('Alt+ArrowDown');

		// KEEP: a later key that does take effect proves the first one was handled
		await editor.select('Commit C');
		await page.keyboard.press('e');
		await expect(editor.action('Commit C')).toHaveAttribute('value', 'edit', { timeout: MaxTimeout });

		// KEEP: read once — a retrying check would pass after a wrong move is reverted
		expect(await editor.getCommitMessages()).toEqual(order);

		await expect(editor.startButton).toBeEnabled({ timeout: MaxTimeout });
	});
});
