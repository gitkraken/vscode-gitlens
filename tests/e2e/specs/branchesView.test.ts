import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import * as process from 'node:process';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { withoutSignInSecrets } from '../fixtures/gkSignIn.js';
import { DefaultTimeout, MaxTimeout } from '../timeouts.js';

const execFileAsync = promisify(execFile);

const createdRepos: string[] = [];

const test = base.extend<object, { removeCreatedRepos: void }>({
	removeCreatedRepos: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright fixtures declare their dependencies by destructuring
		async ({}, use) => {
			await use();
			for (const dir of createdRepos.splice(0)) {
				await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
			}
		},
		// KEEP: auto worker fixtures are torn down after `vscode`, so the repository is removed once the editor has exited
		{ scope: 'worker', auto: true },
	],
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			// KEEP: a quick pick closes when focus returns to the tree the command was run from
			userSettings: { 'gitlens.gitCommands.closeOnFocusOut': false },
			setup: async () => {
				const repoDir = await createTmpDir();
				createdRepos.push(repoDir);

				const git = new GitFixture(repoDir);
				await git.init();
				await git.commit('Add file', 'file.txt', 'one\n');
				await git.commit('Change file', 'file.txt', 'two\n');
				await git.addRemote('origin', 'https://github.com/acme/widgets.git');
				await git.createRemoteBranch('origin', 'main', 'HEAD~1');
				await git.setUpstream('main', 'origin/main');

				await git.checkout('feature', true);
				await git.commit('Add feature', 'feature.txt', 'one\n');
				await git.commit('Change feature', 'feature.txt', 'two\n');
				await git.createRemoteBranch('origin', 'feature');
				await git.reset('HEAD~1');
				await git.setUpstream('feature', 'origin/feature');

				await git.checkout('main');
				await git.branch('local-only');
				await git.branch('gone');
				await git.setUpstream('gone', 'origin/gone');
				await git.branch('to-delete');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe.configure({ mode: 'serial' });

async function readGit(vscode: VSCodeInstance, ...args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', ['-C', vscode.electron.workspacePath, ...args], {
		env: { ...withoutSignInSecrets(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
	});
	return stdout.trim();
}

async function localBranches(vscode: VSCodeInstance): Promise<string[]> {
	return (await readGit(vscode, 'branch', '--format=%(refname:short)')).split('\n').filter(Boolean);
}

async function aheadBehind(vscode: VSCodeInstance, left: string, right: string): Promise<[number, number]> {
	const [ahead, behind] = (await readGit(vscode, 'rev-list', '--left-right', '--count', `${left}...${right}`))
		.split(/\s+/)
		.map(Number);
	return [ahead, behind];
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rows(vscode: VSCodeInstance): Locator {
	return vscode.gitlens.gitlensViewTreeView.getByRole('treeitem');
}

function branchRow(vscode: VSCodeInstance, name: string): Locator {
	return rows(vscode)
		.filter({ has: vscode.page.locator('.label-name', { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
		.first();
}

function description(row: Locator): Locator {
	return row.locator('.label-description');
}

function sectionCount(vscode: VSCodeInstance): Locator {
	return description(
		rows(vscode)
			.filter({ has: vscode.page.locator('.label-name', { hasText: /^BRANCHES$/ }) })
			.first(),
	);
}

async function dismissHover(page: Page): Promise<void> {
	await page.mouse.move(0, 0);
	await page.keyboard.press('Escape');
	// KEEP: a row button's hover lingers after the pointer leaves and swallows the next click on the tree
	await expect(page.locator('.context-view .hover-contents')).toBeHidden({ timeout: MaxTimeout });
}

async function inlineActions(vscode: VSCodeInstance, name: string): Promise<string[]> {
	const actions = branchRow(vscode, name).locator('.actions .action-label');
	await expect(actions.first()).toBeAttached({ timeout: MaxTimeout });
	const labels = await actions.evaluateAll(els => els.map(e => e.getAttribute('aria-label') ?? ''));
	return labels.map(l => l.split('\n')[0]);
}

async function clickInlineAction(vscode: VSCodeInstance, name: string, action: string): Promise<void> {
	const row = branchRow(vscode, name);
	await row.hover();
	await row.locator(`.actions .action-label[aria-label^="${action}"]`).click();
}

async function retry<T>(attempt: () => Promise<T>, timeout: number): Promise<T> {
	const deadline = Date.now() + timeout;
	for (;;) {
		try {
			return await attempt();
		} catch (ex) {
			if (Date.now() > deadline) throw ex;
		}
	}
}

async function openContextMenu(vscode: VSCodeInstance, row: Locator): Promise<Locator> {
	// KEEP: a right click intermittently opens no menu on Windsurf, and the click that focuses a row may expand it
	await row.click();
	await vscode.page.mouse.move(0, 0);
	await expect(row).toHaveAttribute('aria-selected', 'true', { timeout: DefaultTimeout });
	if ((await row.getAttribute('aria-expanded')) === 'true') {
		await vscode.page.keyboard.press('ArrowLeft');
		await expect(row).toHaveAttribute('aria-expanded', 'false', { timeout: DefaultTimeout });
	}

	await vscode.page.keyboard.press('Shift+F10');
	const items = vscode.page.locator('.context-view .action-item').filter({ visible: true });
	await expect(items.first()).toBeVisible({ timeout: DefaultTimeout });
	return items;
}

async function runFromContextMenu(vscode: VSCodeInstance, row: Locator, item: string): Promise<void> {
	const quickPick = vscode.gitlens.quickPick;
	// KEEP: a refresh of the tree closes its open context menu and a click on a settling menu can hit a neighbour,
	// so the item is picked by keyboard and the whole pick is retried until the wizard opens
	await retry(async () => {
		if (await quickPick.isVisible()) return;

		const items = await openContextMenu(vscode, row);
		const focused = items.and(vscode.page.locator('.focused'));
		let found = false;
		for (let i = 0, count = await items.count(); i < count * 2 && !found; i++) {
			await vscode.page.keyboard.press('ArrowDown');
			await expect(focused).toHaveCount(1, { timeout: DefaultTimeout });
			found = (await focused.innerText({ timeout: DefaultTimeout })).trim() === item;
		}

		expect(found, `${item} in the context menu`).toBe(true);
		await vscode.page.keyboard.press('Enter');
		await quickPick.waitForVisible();
	}, MaxTimeout * 4);
}

async function collapseOtherSideBarPanes(vscode: VSCodeInstance): Promise<void> {
	const headers = vscode.gitlens.sidebar.locator.locator('.pane-header:not([aria-label="GitLens Section"])');
	const expanded = headers.and(vscode.page.locator('[aria-expanded="true"]'));
	for (const label of await expanded.evaluateAll(els => els.map(e => e.getAttribute('aria-label') ?? ''))) {
		const header = headers.and(vscode.page.locator(`[aria-label="${label}"]`));
		await header.locator('.title').click();
		await expect(header).toHaveAttribute('aria-expanded', 'false', { timeout: MaxTimeout });
	}
	await expect(expanded).toHaveCount(0, { timeout: MaxTimeout });
}

test.describe('Branches view', () => {
	test.beforeAll(async ({ vscode }) => {
		await vscode.gitlens.showBranchesView();
		await expect(branchRow(vscode, 'local-only')).toBeVisible({ timeout: MaxTimeout * 3 });
		// KEEP: the GitLens pane shares Source Control with other panes and is too short to render a branch's commits
		await collapseOtherSideBarPanes(vscode);
	});

	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.showBranchesView();
		await expect(branchRow(vscode, 'local-only')).toBeVisible({ timeout: MaxTimeout * 3 });
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.quickPick.cancel();
		await dismissHover(vscode.page);
	});

	test('lists every local branch with its upstream state', async ({ vscode }) => {
		const branches = await localBranches(vscode);
		await expect(sectionCount(vscode)).toHaveText(`(${branches.length})`, { timeout: MaxTimeout });
		for (const name of branches) {
			await expect(branchRow(vscode, name)).toBeVisible({ timeout: MaxTimeout });
		}

		const [mainAhead, mainBehind] = await aheadBehind(vscode, 'main', 'origin/main');
		expect([mainAhead, mainBehind], 'fixture: main is ahead of its upstream').toEqual([1, 0]);
		await expect(description(branchRow(vscode, 'main'))).toHaveText(
			new RegExp(`^${mainBehind}↓ ${mainAhead}↑\\s+⇄\\s+origin/main\\s+•`),
			{ timeout: MaxTimeout },
		);

		const [featureAhead, featureBehind] = await aheadBehind(vscode, 'feature', 'origin/feature');
		expect([featureAhead, featureBehind], 'fixture: feature is behind its upstream').toEqual([0, 1]);
		await expect(description(branchRow(vscode, 'feature'))).toHaveText(
			new RegExp(`^${featureBehind}↓ ${featureAhead}↑\\s+⇄\\s+origin/feature\\s+•`),
			{ timeout: MaxTimeout },
		);

		await expect(description(branchRow(vscode, 'local-only'))).toHaveText(/^[^↓↑⇄⚠]+ ago$/, {
			timeout: MaxTimeout,
		});

		await expect(description(branchRow(vscode, 'gone'))).toHaveText(/^⚠\s+origin\/gone\s+•/, {
			timeout: MaxTimeout,
		});
	});

	test('offers actions that match each branch state', async ({ vscode }) => {
		const main = await inlineActions(vscode, 'main');
		expect(main).toContain('Switch Branch...');
		expect(main).toContain('Push');
		expect(main).not.toContain('Switch to Branch...');
		expect(main).not.toContain('Pull');
		expect(main).not.toContain('Publish Branch');
		expect(main).not.toContain('Compare with HEAD');

		const feature = await inlineActions(vscode, 'feature');
		expect(feature).toContain('Switch to Branch...');
		expect(feature).toContain('Pull');
		expect(feature).toContain('Compare with HEAD');
		expect(feature).not.toContain('Switch Branch...');
		expect(feature).not.toContain('Push');
		expect(feature).not.toContain('Publish Branch');

		const localOnly = await inlineActions(vscode, 'local-only');
		expect(localOnly).toContain('Switch to Branch...');
		expect(localOnly).toContain('Publish Branch');
		expect(localOnly).not.toContain('Switch Branch...');

		const gone = await inlineActions(vscode, 'gone');
		expect(gone).toContain('Switch to Branch...');
		expect(gone).not.toContain('Publish Branch');
		expect(gone).not.toContain('Push');
		expect(gone).not.toContain('Pull');
	});

	test('expanding the current branch shows its outgoing count and its commits', async ({ vscode }) => {
		const main = branchRow(vscode, 'main');
		await main.click({ timeout: MaxTimeout });
		await expect(main).toHaveAttribute('aria-expanded', 'true', { timeout: MaxTimeout });

		try {
			const [ahead] = await aheadBehind(vscode, 'main', 'origin/main');
			const outgoing = rows(vscode).filter({
				has: vscode.page.locator('.label-name', { hasText: /^Outgoing$/ }),
			});
			await expect(description(outgoing)).toHaveText(new RegExp(`^${ahead} commits? to push to origin$`), {
				timeout: MaxTimeout,
			});

			const subjects = (await readGit(vscode, 'log', '--format=%s', 'main')).split('\n');
			const commits = vscode.gitlens.gitlensViewTreeView.locator('[role="treeitem"][aria-level="2"]').filter({
				has: vscode.page.locator('.label-description', { hasText: / ago$/ }),
			});
			await expect(commits.locator('.label-name')).toHaveText(
				subjects.map(s => new RegExp(`${escapeRegExp(s)}$`)),
				{ timeout: MaxTimeout },
			);
		} finally {
			await main.click({ timeout: MaxTimeout });
			await expect(main).toHaveAttribute('aria-expanded', 'false', { timeout: MaxTimeout });
		}
	});

	test('Compare with HEAD shows the comparison in Search & Compare', async ({ vscode }) => {
		const [ahead, behind] = await aheadBehind(vscode, 'feature', 'HEAD');
		expect([ahead, behind], 'fixture: feature has one commit HEAD does not').toEqual([1, 0]);

		await clickInlineAction(vscode, 'feature', 'Compare with HEAD');

		try {
			const tree = vscode.gitlens.sidebar.getTree('Search & Compare');
			await expect(tree.getByRole('treeitem', { name: /^Comparing feature with HEAD\b/ })).toBeVisible({
				timeout: MaxTimeout,
			});
			await expect(tree.getByRole('treeitem', { name: new RegExp(`^Behind ${behind} commits?\\b`) })).toBeVisible(
				{ timeout: MaxTimeout },
			);
			await expect(tree.getByRole('treeitem', { name: new RegExp(`^Ahead ${ahead} commits?\\b`) })).toBeVisible({
				timeout: MaxTimeout,
			});
		} finally {
			await vscode.gitlens.executeCommand('gitlens.views.searchAndCompare.clear');
		}
	});

	test('Switch to Branch checks out the branch after confirmation', async ({ vscode }) => {
		const quickPick = vscode.gitlens.quickPick;
		try {
			await clickInlineAction(vscode, 'feature', 'Switch to Branch...');
			await quickPick.waitForVisible();
			await quickPick.waitForTitle(/^Confirm Switch to Branch feature\b/);
			await quickPick.selectItem(/^Switch to Branch/);

			await expect
				.poll(() => readGit(vscode, 'branch', '--show-current'), { timeout: MaxTimeout })
				.toBe('feature');
			await expect
				.poll(() => inlineActions(vscode, 'feature'), { timeout: MaxTimeout * 3 })
				.toContain('Switch Branch...');
			await expect
				.poll(() => inlineActions(vscode, 'main'), { timeout: MaxTimeout * 3 })
				.toContain('Switch to Branch...');
		} finally {
			await readGit(vscode, 'checkout', '--quiet', '--force', 'main');
			await vscode.gitlens.executeCommand('gitlens.views.branches.refresh');
			await expect
				.poll(() => inlineActions(vscode, 'main'), { timeout: MaxTimeout * 3 })
				.toContain('Switch Branch...');
		}
	});

	test('Delete Branch removes the branch after confirmation', async ({ vscode }) => {
		const quickPick = vscode.gitlens.quickPick;
		const before = await localBranches(vscode);
		expect(before, 'fixture: to-delete exists').toContain('to-delete');

		await runFromContextMenu(vscode, branchRow(vscode, 'to-delete'), 'Delete Branch...');
		await quickPick.waitForTitle(/^Confirm Delete Branch/);
		await expect(await quickPick.getVisibleItem(/^Delete Branch/)).toContainText('to-delete');
		await quickPick.selectItem(/^Delete Branch/);
		// KEEP: the wizard closes only once the whole command has run
		await quickPick.waitForHidden(MaxTimeout * 3);

		expect(await localBranches(vscode)).toEqual(before.filter(b => b !== 'to-delete'));
		await expect(branchRow(vscode, 'to-delete')).toBeHidden({ timeout: MaxTimeout });
		await expect(sectionCount(vscode)).toHaveText(`(${before.length - 1})`, { timeout: MaxTimeout });
	});
});
