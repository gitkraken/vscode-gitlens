# E2E Tests

Create `tests/e2e/specs/<feature>.test.ts`. Don't guess at selectors. Look first for an existing method in [tests/e2e/pageObjects/](../../../../tests/e2e/pageObjects/): `vscodePage.ts` covers the editor (tabs, text, selection, settings, clipboard), `gitLensPage.ts` the GitLens views and webviews. Find the rest in a running editor with `/live-inspect`. Command ids and labels are in `contributions.json`.

## Template

```typescript
import * as process from 'node:process';
import { test as base, createTmpDir, expect, GitFixture, requirePrecondition } from '../baseTest.js';
import { MaxTimeout } from '../timeouts.js';

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();
				await git.branch('feature');
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe('Branches view', () => {
	test.describe.configure({ mode: 'default' });

	test.beforeEach(async ({ vscode }) => {
		requirePrecondition(await vscode.gitlens.hasActivityBar(), 'Editor has no standard activity bar (e.g. Cursor)');
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('lists a local branch', async ({ vscode }) => {
		await vscode.gitlens.showBranchesView();
		await vscode.gitlens.collapseOtherSideBarPanes();

		const branch = vscode.gitlens.gitlensViewTreeView
			.getByRole('treeitem')
			.filter({ has: vscode.page.locator('.label-name', { hasText: /^feature$/ }) });
		await expect(branch).toBeVisible({ timeout: MaxTimeout });
	});
});
```

`git.init()` already makes the first commit. Other fixture methods: [tests/e2e/fixtures/git.ts](../../../../tests/e2e/fixtures/git.ts). In a test, the repository path is `vscode.electron.workspacePath`; to use another value from `setup`, such as a commit SHA, assign it there to a module-level variable.

## Rules

- **Mode:** `default` for independent tests, `serial` only when a test needs what an earlier one left. Why, and what a shared editor carries over: [Shared VS Code instances and `serial` mode](../../../../docs/testing.md#shared-vs-code-instances-and-serial-mode).
- **Clean up:** `resetUI()` only closes UI. Restore settings, git state and anything else the test changes in `afterEach`, which also runs after a failure.
- **Preconditions:** when the editor or the setup should provide something, use `requirePrecondition(met, reason)`, not `test.skip` or an `if` around the assertions: [Skips for a missing precondition](../../../../docs/testing.md#skips-for-a-missing-precondition-requireprecondition). Drop the template's activity bar check when the test doesn't use the activity bar or a side bar view.
- **Titles** are the test's identity in the reports: keep them stable, without line numbers or editor names.

## Instead of pauses, `force` and `.first()`

| Don't                             | Do                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page.waitForTimeout(…)`          | Wait for the state the next step needs: `await expect(locator).toBeVisible({ timeout: MaxTimeout })`, `.toHaveText()`, `.toHaveCount()`. For a value that isn't in the DOM (a setting, git, the clipboard): `await expect.poll(() => read(), { timeout: MaxTimeout }).toBe(…)`. For steps that must be repeated together: `await expect(async () => { … }).toPass({ timeout: MaxTimeout })`. |
| `if (await locator.isVisible())`  | `isVisible()` doesn't wait. Assert with `await expect(locator).toBeVisible({ timeout: MaxTimeout })`.                                                                                                                                                                                                                                                                                        |
| `click({ force: true })`          | Remove what blocks the click: wait for the overlay to go (`await expect(overlay).toBeHidden({ timeout: MaxTimeout })`), or `hover()` the row before clicking its inline action. When the click isn't what you test, run the command: `vscode.gitlens.executeCommand(…)`.                                                                                                                     |
| `.first()` to silence strict mode | Make the locator match one element: scope it to its container, use an exact name, or add `.filter({ has: … })` or `.filter({ visible: true })`. Keep `.first()` only where several matches are expected and any of them will do.                                                                                                                                                             |

Always pass a timeout to a wait, from `tests/e2e/timeouts.ts`. The default for `expect` is 60 seconds, the same as for the whole test, so without one a missing element can end as a bare test timeout instead of a failed assertion.

## Webviews

The Commit Graph has a page object. Resolve the frame again after webviews open or close, don't keep it:

```typescript
const graph = await vscode.gitlens.graph.frame(MaxTimeout * 3);
```

For another webview, use `vscode.gitlens.getGitLensWebview(title, purpose, MaxTimeout * 3)`; `purpose` is `webviewView` (a view), `webviewPanel` (an editor tab) or `customEditor`. It returns `null` when the webview isn't found, so assert that it was. Both calls wait 5 seconds by default, too short for a webview's first open. When to add a page object: [Page objects and webview frames](../../../../docs/testing.md#page-objects-and-webview-frames).

## Pro features

```typescript
await using _ = await vscode.gitlens.startSubscriptionSimulation({
	state: 6 /* SubscriptionState.Paid */,
	planId: 'pro',
});
```

Use `await using`: plain `using` doesn't wait for the simulation to stop, so it can leak into the next test.

Use a real account only when a simulated plan isn't enough: [Opt-in specs: signed-in workers](../../../../docs/testing.md#opt-in-specs-signed-in-workers-signed-in).

## Commands

```bash
# the editor runs dist/, so rebuild after every change to the product code
pnpm run bundle:e2e
pnpm exec playwright test -c tests/e2e/playwright.config.ts tests/e2e/specs/<feature>.test.ts

# before finishing, repeat the new test to catch a flaky one
pnpm exec playwright test -c tests/e2e/playwright.config.ts --grep "lists a local branch" --repeat-each=5
```

When a test fails: [Debugging Test Failures](../../../../docs/testing.md#debugging-test-failures).
