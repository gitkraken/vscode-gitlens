import { execFile } from 'node:child_process';
import { realpath, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, DefaultTimeout, expect, GitFixture, MaxTimeout } from '../baseTest.js';
import { withoutSignInSecrets } from '../fixtures/gkSignIn.js';

const execFileAsync = promisify(execFile);

const createdDirs: string[] = [];
let linkedRoot = '';

const test = base.extend<object, { removeCreatedDirs: void }>({
	removeCreatedDirs: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright fixtures declare their dependencies by destructuring
		async ({}, use) => {
			await use();
			for (const dir of createdDirs.splice(0)) {
				await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
			}
		},
		// KEEP: auto worker fixtures are torn down after `vscode`, so the folders are removed once the editor has exited
		{ scope: 'worker', auto: true },
	],
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			// KEEP: a quick pick closes when focus returns to the tree the command was run from
			userSettings: { 'gitlens.gitCommands.closeOnFocusOut': false },
			setup: async () => {
				const repoDir = await createTmpDir();
				linkedRoot = await createTmpDir();
				// KEEP: Create Worktree writes outside both temp dirs, so `<repo>.worktrees` is removed too
				createdDirs.push(repoDir, linkedRoot, `${repoDir}.worktrees`);

				const git = new GitFixture(repoDir);
				await git.init();
				await git.commit('Add file', 'file.txt', 'one\n');

				for (const branch of ['feature', 'to-delete', 'external']) {
					await git.branch(branch);
					await git.worktree(path.join(linkedRoot, branch), branch);
				}
				await git.branch('spare');

				const feature = new GitFixture(path.join(linkedRoot, 'feature'));
				await feature.commit('Add feature', 'feature.txt', 'one\n');
				await writeFile(path.join(linkedRoot, 'feature', 'file.txt'), 'pending\n');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe.configure({ mode: 'serial' });

type Worktree = { path: string; branch: string | undefined };

async function gitIn(dir: string, ...args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', ['-C', dir, ...args], {
		env: { ...withoutSignInSecrets(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
	});
	return stdout.trim();
}

function readGit(vscode: VSCodeInstance, ...args: string[]): Promise<string> {
	return gitIn(vscode.electron.workspacePath, ...args);
}

async function worktrees(vscode: VSCodeInstance): Promise<Worktree[]> {
	let list = '';
	// KEEP: `git worktree list` fails while a concurrent `git worktree add` is half-written
	await expect(async () => {
		list = await readGit(vscode, 'worktree', 'list', '--porcelain');
	}).toPass({ timeout: MaxTimeout });
	return list
		.split(/\n\n+/)
		.filter(Boolean)
		.map(entry => ({
			path: /^worktree (.+)$/m.exec(entry)![1],
			branch: /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1],
		}));
}

async function worktreeBranches(vscode: VSCodeInstance): Promise<string[]> {
	return (await worktrees(vscode)).map(w => w.branch ?? '').sort();
}

async function samePath(a: string, b: string): Promise<boolean> {
	const normalize = async (p: string) => (await realpath(p)).replace(/\\/g, '/').toLowerCase();
	return (await normalize(a)) === (await normalize(b));
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function levelRows(vscode: VSCodeInstance, level: number): Locator {
	return vscode.gitlens.gitlensViewTreeView.locator(`[role="treeitem"][aria-level="${level}"]`);
}

function rowNamed(vscode: VSCodeInstance, label: string, level = 1): Locator {
	return levelRows(vscode, level)
		.filter({ has: vscode.page.locator('.label-name', { hasText: new RegExp(`^${escapeRegExp(label)}$`) }) })
		.first();
}

function worktreeRows(vscode: VSCodeInstance): Locator {
	return levelRows(vscode, 1).filter({
		hasNot: vscode.page.locator('.label-name', { hasText: /^WORKTREES$/ }),
	});
}

async function inlineActions(row: Locator): Promise<string[]> {
	const actions = row.locator('.actions .action-label');
	await expect(actions.first()).toBeAttached({ timeout: MaxTimeout });
	return actions.evaluateAll(els => els.map(e => (e.getAttribute('aria-label') ?? '').split('\n')[0]));
}

async function openContextMenu(vscode: VSCodeInstance, row: Locator): Promise<Locator> {
	// KEEP: a right click intermittently opens no menu on Windsurf, and the click that focuses a row also expands it
	await row.click();
	await vscode.page.mouse.move(0, 0);
	await expect(row).toHaveAttribute('aria-selected', 'true', { timeout: DefaultTimeout });
	await vscode.page.keyboard.press('ArrowLeft');
	await expect(row).toHaveAttribute('aria-expanded', 'false', { timeout: DefaultTimeout });
	await vscode.page.keyboard.press('Shift+F10');
	const items = vscode.page.locator('.context-view .action-item').filter({ visible: true });
	await expect(items.first()).toBeVisible({ timeout: DefaultTimeout });
	return items;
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

async function readContextMenu(vscode: VSCodeInstance, row: Locator): Promise<string[]> {
	// KEEP: a refresh of the tree closes its open context menu, so a menu that closed under the read is read again
	const texts = await retry(async () => {
		await vscode.page.keyboard.press('Escape');
		const items = await openContextMenu(vscode, row);
		const read = (await items.allInnerTexts()).map(t => t.trim()).filter(Boolean);
		expect(await items.first().isVisible(), 'the menu stayed open for the read').toBe(true);
		return read;
	}, MaxTimeout * 3);
	await vscode.page.keyboard.press('Escape');
	await dismissHover(vscode.page);
	return texts;
}

async function openDeleteWorktree(vscode: VSCodeInstance, row: Locator): Promise<void> {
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
			found = (await focused.innerText()).trim() === 'Delete Worktree...';
		}

		expect(found, 'Delete Worktree... in the worktree menu').toBe(true);
		await vscode.page.keyboard.press('Enter');
		await quickPick.waitForVisible();
	}, MaxTimeout * 4);
	await quickPick.waitForTitle(/^Confirm Delete Worktree/);
}

async function dismissHover(page: Page): Promise<void> {
	await page.mouse.move(0, 0);
	await page.keyboard.press('Escape');
	// KEEP: a row button's hover lingers after the pointer leaves and swallows the next click on the tree
	await expect(page.locator('.context-view .hover-contents')).toBeHidden({ timeout: MaxTimeout });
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

async function expandWhile(row: Locator, check: () => Promise<void>): Promise<void> {
	await row.click();
	await expect(row).toHaveAttribute('aria-expanded', 'true', { timeout: MaxTimeout });
	try {
		await check();
	} finally {
		await row.click();
		await expect(row).toHaveAttribute('aria-expanded', 'false', { timeout: MaxTimeout });
	}
}

test.describe('Worktrees view', () => {
	test.beforeAll(async ({ vscode }) => {
		await vscode.gitlens.showWorktreesView();
		await expect(rowNamed(vscode, 'feature')).toBeVisible({ timeout: MaxTimeout * 3 });
		// KEEP: the GitLens pane shares Source Control with other panes and is too short to render a worktree's children
		await collapseOtherSideBarPanes(vscode);
	});

	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.showWorktreesView();
		await expect(rowNamed(vscode, 'feature')).toBeVisible({ timeout: MaxTimeout * 3 });
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.quickPick.cancel();
		await dismissHover(vscode.page);
	});

	test('lists the main worktree and every linked worktree by branch', async ({ vscode }) => {
		const branches = await worktreeBranches(vscode);
		expect(branches, 'fixture: main and three linked worktrees').toEqual([
			'external',
			'feature',
			'main',
			'to-delete',
		]);

		await expect
			.poll(async () => (await worktreeRows(vscode).locator('.label-name').allInnerTexts()).sort(), {
				timeout: MaxTimeout,
			})
			.toEqual(branches);
		await expect(rowNamed(vscode, 'main').locator('.custom-view-tree-node-item-icon')).toContainClass(
			'codicon-check',
		);

		expect(await inlineActions(rowNamed(vscode, 'main')), 'the active worktree').not.toContain(
			'Open Worktree in New Window',
		);
		expect(await inlineActions(rowNamed(vscode, 'feature'))).toContain('Open Worktree in New Window');

		const mainMenu = await readContextMenu(vscode, rowNamed(vscode, 'main'));
		expect(mainMenu, 'the worktree menu').toContain('Open in Integrated Terminal');
		expect(mainMenu).not.toContain('Open Worktree in New Window');
		expect(mainMenu).not.toContain('Delete Worktree...');
		expect(await readContextMenu(vscode, rowNamed(vscode, 'feature'))).toEqual(
			expect.arrayContaining(['Open Worktree in New Window', 'Delete Worktree...']),
		);
	});

	test('expanding a worktree shows its uncommitted changes and its own commits', async ({ vscode }) => {
		expect(await gitIn(path.join(linkedRoot, 'feature'), 'status', '--porcelain'), 'fixture: pending change').toBe(
			'M file.txt',
		);
		const subjects = (await readGit(vscode, 'log', '--format=%s', 'feature')).split('\n');
		expect(subjects, 'fixture: feature has its own commit').toContain('Add feature');
		expect(await readGit(vscode, 'log', '--format=%s', 'main'), 'fixture: main lacks it').not.toContain(
			'Add feature',
		);

		await expandWhile(rowNamed(vscode, 'feature'), async () => {
			await expect(rowNamed(vscode, 'Uncommitted changes', 2)).toBeVisible({ timeout: MaxTimeout });
			const commits = levelRows(vscode, 2).filter({
				has: vscode.page.locator('.label-description', { hasText: / ago$/ }),
			});
			await expect(commits.locator('.label-name')).toHaveText(
				subjects.map(s => new RegExp(`${escapeRegExp(s)}$`)),
				{ timeout: MaxTimeout },
			);
		});

		await expandWhile(rowNamed(vscode, 'to-delete'), async () => {
			await expect(levelRows(vscode, 2).first()).toBeVisible({ timeout: MaxTimeout });
			await expect(rowNamed(vscode, 'Uncommitted changes', 2)).toHaveCount(0);
		});
	});

	test('Create Worktree creates a worktree for the chosen branch', async ({ vscode }) => {
		const quickPick = vscode.gitlens.quickPick;
		const header = rowNamed(vscode, 'WORKTREES');
		await header.hover();
		await header.locator('.actions .action-label[aria-label^="Create Worktree..."]').click();

		await quickPick.waitForVisible();
		await quickPick.waitForTitle(/^Select Branch to Create Worktree From/);
		await quickPick.selectItem(/^spare\b/);
		await quickPick.waitForTitle(/^Confirm Create Worktree/);
		// KEEP: the default opens the new worktree in another window or workspace, which this editor can't follow
		const create = await quickPick.getVisibleItem(/^Create Worktree from Branch/);
		await expect(create, 'opens after creating by default').toContainText(', then', { timeout: MaxTimeout });
		await quickPick.selectItem(/^Don't Open/);
		await expect(create).toContainText('spare', { timeout: MaxTimeout });
		await expect(create).not.toContainText(', then', { timeout: MaxTimeout });
		await quickPick.selectItem(/^Create Worktree from Branch/);

		await expect.poll(() => worktreeBranches(vscode), { timeout: MaxTimeout }).toContain('spare');
		const created = (await worktrees(vscode)).find(w => w.branch === 'spare')!;
		expect(path.basename(created.path)).toBe('spare');
		expect(
			await samePath(path.dirname(created.path), `${vscode.electron.workspacePath}.worktrees`),
			`created in the default location (${created.path})`,
		).toBe(true);
		await expect(rowNamed(vscode, 'spare')).toBeVisible({ timeout: MaxTimeout * 3 });
	});

	test("Delete Worktree flags a worktree's uncommitted changes on its confirm step", async ({ vscode }) => {
		const quickPick = vscode.gitlens.quickPick;
		await openDeleteWorktree(vscode, rowNamed(vscode, 'feature'));

		await expect(await quickPick.getVisibleItem(/^Contains uncommitted changes/)).toContainText(
			'feature has uncommitted changes',
		);
		await quickPick.cancel();
	});

	test('Delete Worktree removes the worktree and keeps its branch', async ({ vscode }) => {
		const quickPick = vscode.gitlens.quickPick;
		expect(await worktreeBranches(vscode), 'fixture: to-delete has a worktree').toContain('to-delete');

		await openDeleteWorktree(vscode, rowNamed(vscode, 'to-delete'));
		// KEEP: the step rebuilds its rows when its uncommitted-changes check settles, which can swallow an earlier click
		await expect(quickPick.locator.getByText('Checking Worktrees...')).toHaveCount(0, { timeout: MaxTimeout });
		await quickPick.selectItem(/^Delete Worktree/);
		// KEEP: branches are deleted after the worktree, and the wizard closes only once the whole command has run
		await quickPick.waitForHidden(MaxTimeout * 3);

		expect(await worktreeBranches(vscode)).not.toContain('to-delete');
		expect(await readGit(vscode, 'branch', '--list', 'to-delete'), 'the branch is kept').toContain('to-delete');
		await expect(rowNamed(vscode, 'to-delete')).toBeHidden({ timeout: MaxTimeout * 3 });
	});

	test('a worktree removed outside GitLens leaves the view', async ({ vscode }) => {
		expect(await worktreeBranches(vscode), 'fixture: external has a worktree').toContain('external');
		await expect(rowNamed(vscode, 'external')).toBeVisible({ timeout: MaxTimeout });

		await readGit(vscode, 'worktree', 'remove', '--force', path.join(linkedRoot, 'external'));

		await expect(rowNamed(vscode, 'external')).toBeHidden({ timeout: MaxTimeout * 3 });
		await expect(rowNamed(vscode, 'feature')).toBeVisible();
	});
});
