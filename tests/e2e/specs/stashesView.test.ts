import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { withoutSignInSecrets } from '../fixtures/gkSignIn.js';
import { MaxTimeout } from '../timeouts.js';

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

				await git.createFile('file.txt', 'first change\n');
				await git.stash('First stash');

				await git.createFile('file.txt', 'second change\n');
				await git.createFile('new.txt', 'new\n');
				await git.stash('Second stash', { includeUntracked: true });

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

async function stashMessages(vscode: VSCodeInstance): Promise<string[]> {
	return (await readGit(vscode, 'stash', 'list', '--format=%gs'))
		.split('\n')
		.filter(Boolean)
		.map(s => s.replace(/^On [^:]+: /, ''));
}

async function readWorkingFile(vscode: VSCodeInstance, name: string): Promise<string | undefined> {
	try {
		return (await readFile(path.join(vscode.electron.workspacePath, name), 'utf8')).replace(/\r\n/g, '\n');
	} catch {
		// KEEP: git deletes and rewrites files while applying a stash, so a poll can land between the two
		return undefined;
	}
}

async function stashEntry(vscode: VSCodeInstance, message: string): Promise<string | undefined> {
	const entries = (await readGit(vscode, 'stash', 'list', '--format=%H %gs')).split('\n');
	return entries.find(e => e.endsWith(` ${message}`))?.split(' ')[0];
}

async function restoreWorkingTree(vscode: VSCodeInstance): Promise<void> {
	await readGit(vscode, 'checkout', '--force', 'HEAD', '--', '.');
	await readGit(vscode, 'clean', '--force', '--quiet');
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rows(vscode: VSCodeInstance): Locator {
	return vscode.gitlens.gitlensViewTreeView.getByRole('treeitem');
}

function rowNamed(vscode: VSCodeInstance, label: string): Locator {
	return rows(vscode)
		.filter({ has: vscode.page.locator('.label-name', { hasText: new RegExp(`^${escapeRegExp(label)}$`) }) })
		.first();
}

function stashRows(vscode: VSCodeInstance): Locator {
	return vscode.gitlens.gitlensViewTreeView.locator('[role="treeitem"][aria-level="1"]').filter({
		has: vscode.page.locator('.actions .action-label[aria-label="Drop Stash..."]'),
	});
}

function sectionCount(vscode: VSCodeInstance): Locator {
	return rowNamed(vscode, 'STASHES').locator('.label-description');
}

async function dismissHover(page: Page): Promise<void> {
	await page.mouse.move(0, 0);
	await page.keyboard.press('Escape');
	// KEEP: a row button's hover lingers after the pointer leaves and swallows the next click on the tree
	await expect(page.locator('.context-view .hover-contents')).toBeHidden({ timeout: MaxTimeout });
}

async function clickInlineAction(row: Locator, action: string): Promise<void> {
	await row.hover();
	await row.locator(`.actions .action-label[aria-label^="${action}"]`).click();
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

async function confirm(vscode: VSCodeInstance, title: string | RegExp, item: RegExp): Promise<void> {
	const quickPick = vscode.gitlens.quickPick;
	await quickPick.waitForVisible();
	await quickPick.waitForTitle(title);
	await quickPick.selectItem(item);
}

async function submitInput(vscode: VSCodeInstance, title: string, text: string): Promise<void> {
	const quickPick = vscode.gitlens.quickPick;
	await quickPick.waitForVisible();
	await quickPick.waitForTitle(title);
	await quickPick.input.fill(text);
	await quickPick.input.press('Enter');
}

test.describe('Stashes view', () => {
	test.beforeAll(async ({ vscode }) => {
		await vscode.gitlens.showStashesView();
		await expect(rowNamed(vscode, 'First stash')).toBeVisible({ timeout: MaxTimeout * 3 });
		// KEEP: the GitLens pane shares Source Control with other panes and is too short to render a stash's files
		await collapseOtherSideBarPanes(vscode);
	});

	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.showStashesView();
		await expect(rowNamed(vscode, 'STASHES')).toBeVisible({ timeout: MaxTimeout * 3 });
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.quickPick.cancel();
		await dismissHover(vscode.page);
	});

	test('lists every stash, newest first, with its branch', async ({ vscode }) => {
		const messages = await stashMessages(vscode);
		expect(messages, 'fixture: two stashes').toEqual(['Second stash', 'First stash']);
		const branch = await readGit(vscode, 'branch', '--show-current');

		await expect(sectionCount(vscode)).toHaveText(`(${messages.length})`, { timeout: MaxTimeout });
		await expect(stashRows(vscode).locator('.label-name')).toHaveText(messages, { timeout: MaxTimeout });
		for (const message of messages) {
			await expect(rowNamed(vscode, message).locator('.label-description')).toHaveText(
				new RegExp(`^${escapeRegExp(branch)},\\s(?:.+\\sago|now)$`),
				{ timeout: MaxTimeout },
			);
		}
	});

	test('expanding a stash lists the files it holds', async ({ vscode }) => {
		const files = (await readGit(vscode, 'stash', 'show', '--name-only', '--include-untracked', 'stash@{0}'))
			.split('\n')
			.filter(Boolean)
			.sort();
		expect(files, 'fixture: a tracked change and an untracked file').toEqual(['file.txt', 'new.txt']);

		const stash = rowNamed(vscode, 'Second stash');
		await stash.click();
		await expect(stash).toHaveAttribute('aria-expanded', 'true', { timeout: MaxTimeout });
		try {
			const children = vscode.gitlens.gitlensViewTreeView.locator('[role="treeitem"][aria-level="2"]');
			await expect(children.locator('.label-name')).toHaveText(files, { timeout: MaxTimeout });
		} finally {
			await stash.click();
			await expect(stash).toHaveAttribute('aria-expanded', 'false', { timeout: MaxTimeout });
		}
	});

	test('Apply Stash restores the changes and keeps the stash', async ({ vscode }) => {
		const before = await stashMessages(vscode);
		try {
			await clickInlineAction(rowNamed(vscode, 'First stash'), 'Apply / Pop Stash...');
			await expect(await vscode.gitlens.quickPick.getVisibleItem(/^Apply Stash/)).toContainText('First stash');
			await confirm(vscode, 'Confirm Apply Stash', /^Apply Stash/);

			await expect
				.poll(() => readWorkingFile(vscode, 'file.txt'), { timeout: MaxTimeout })
				.toBe('first change\n');
			expect(await stashMessages(vscode)).toEqual(before);
		} finally {
			await restoreWorkingTree(vscode);
		}
	});

	test('Rename Stash changes its message', async ({ vscode }) => {
		const branch = await readGit(vscode, 'branch', '--show-current');
		const sha = await stashEntry(vscode, `On ${branch}: First stash`);
		expect(sha, 'fixture: First stash exists').toBeDefined();

		await clickInlineAction(rowNamed(vscode, 'First stash'), 'Rename Stash...');
		await vscode.gitlens.quickPick.waitForVisible();
		await vscode.gitlens.quickPick.waitForTitle('Rename Stash');
		await expect(vscode.gitlens.quickPick.input).toHaveValue('First stash', { timeout: MaxTimeout });
		await submitInput(vscode, 'Rename Stash', 'Renamed stash');
		await expect(await vscode.gitlens.quickPick.getVisibleItem(/^Rename Stash/)).toContainText('First stash');
		await confirm(vscode, 'Confirm Rename Stash', /^Rename Stash/);

		await expect
			.poll(async () => (await stashMessages(vscode)).sort(), { timeout: MaxTimeout })
			.toEqual(['Renamed stash', 'Second stash']);
		expect(await stashEntry(vscode, `On ${branch}: Renamed stash`), 'the renamed entry keeps its commit').toBe(sha);
		await expect(rowNamed(vscode, 'Renamed stash')).toBeVisible({ timeout: MaxTimeout * 3 });
		await expect(rowNamed(vscode, 'First stash')).toBeHidden({ timeout: MaxTimeout });
	});

	test('Stash All Changes stashes the working tree with a message', async ({ vscode }) => {
		const before = await stashMessages(vscode);
		await writeFile(path.join(vscode.electron.workspacePath, 'file.txt'), 'pending\n');
		try {
			await clickInlineAction(rowNamed(vscode, 'STASHES'), 'Stash All Changes...');
			await submitInput(vscode, 'Push Stash', 'Pending work');

			await expect
				.poll(() => stashMessages(vscode), { timeout: MaxTimeout })
				.toEqual(['Pending work', ...before]);
			await expect.poll(() => readWorkingFile(vscode, 'file.txt'), { timeout: MaxTimeout }).toBe('one\n');
			await expect(rowNamed(vscode, 'Pending work')).toBeVisible({ timeout: MaxTimeout * 3 });
		} finally {
			await restoreWorkingTree(vscode);
		}
	});

	test('Pop Stash restores the changes and removes the stash', async ({ vscode }) => {
		const before = await stashMessages(vscode);
		try {
			await clickInlineAction(rowNamed(vscode, 'Second stash'), 'Apply / Pop Stash...');
			await expect(await vscode.gitlens.quickPick.getVisibleItem(/^Pop Stash/)).toContainText('Second stash');
			await confirm(vscode, 'Confirm Apply Stash', /^Pop Stash/);

			await expect
				.poll(() => readWorkingFile(vscode, 'file.txt'), { timeout: MaxTimeout })
				.toBe('second change\n');
			await expect.poll(() => readWorkingFile(vscode, 'new.txt'), { timeout: MaxTimeout }).toBe('new\n');
			await expect
				.poll(() => stashMessages(vscode), { timeout: MaxTimeout })
				.toEqual(before.filter(m => m !== 'Second stash'));
			await expect(rowNamed(vscode, 'Second stash')).toBeHidden({ timeout: MaxTimeout * 3 });
			await expect(sectionCount(vscode)).toHaveText(`(${before.length - 1})`, { timeout: MaxTimeout });
		} finally {
			await restoreWorkingTree(vscode);
		}
	});

	test('Drop Stash deletes the stash after confirmation', async ({ vscode }) => {
		const before = await stashMessages(vscode);
		const target = before[0];

		await clickInlineAction(rowNamed(vscode, target), 'Drop Stash...');
		await expect(await vscode.gitlens.quickPick.getVisibleItem(/^Drop Stash/)).toContainText(target);
		await confirm(vscode, 'Confirm Drop Stashes', /^Drop Stash/);

		await expect
			.poll(() => stashMessages(vscode), { timeout: MaxTimeout })
			.toEqual(before.filter(m => m !== target));
		await expect(rowNamed(vscode, target)).toBeHidden({ timeout: MaxTimeout * 3 });
		await expect(sectionCount(vscode)).toHaveText(`(${before.length - 1})`, { timeout: MaxTimeout });
	});
});
