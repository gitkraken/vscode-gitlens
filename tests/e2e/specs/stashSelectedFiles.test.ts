import { execFile } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import { promisify } from 'node:util';
import type { FrameLocator, Locator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { withoutSignInSecrets } from '../fixtures/gkSignIn.js';
import {
	graphDetailsRegion,
	scrollDetailsToFileTree,
	selectGraphWip,
	waitForGraphRowsRendered,
	widenSideBarForGraph,
} from '../graphHelpers.js';
import { DefaultTimeout, MaxTimeout } from '../timeouts.js';

const execFileAsync = promisify(execFile);

const committedFiles = [
	'app/[id]/page.tsx',
	'app/i/page.tsx',
	'deleted.txt',
	'file1.txt',
	'file2.txt',
	'file3.txt',
	'original.txt',
];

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
			userSettings: {
				// KEEP: a quick pick closes when focus returns to the tree the command was run from
				'gitlens.gitCommands.closeOnFocusOut': false,
				'scm.defaultViewMode': 'list',
				// KEEP: the diff a clicked row opens would otherwise reveal its row and drop the rest of the selection
				'scm.autoReveal': false,
			},
			setup: async () => {
				const repoDir = await createTmpDir();
				createdRepos.push(repoDir);

				const git = new GitFixture(repoDir);
				await git.init();
				// KEEP: GitLens runs git with the machine's config, where `core.autocrlf` would rewrite the stashed files
				await git.config('core.autocrlf', 'false');
				for (const file of committedFiles) {
					await mkdir(path.dirname(path.join(repoDir, file)), { recursive: true });
					await git.commit(`Add ${file}`, file, original(file));
				}
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.describe.configure({ mode: 'default' });

function original(file: string): string {
	return `original content of ${file}\n`;
}

function changed(file: string): string {
	return `changed content of ${file}\n`;
}

async function readGit(vscode: VSCodeInstance, ...args: string[]): Promise<string> {
	// KEEP: a polled `git status` would otherwise take `index.lock` while GitLens writes the index
	const { stdout } = await execFileAsync(
		'git',
		['--no-optional-locks', '-C', vscode.electron.workspacePath, ...args],
		{ env: { ...withoutSignInSecrets(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } },
	);
	return stdout;
}

async function readGitLines(vscode: VSCodeInstance, ...args: string[]): Promise<string[]> {
	return (await readGit(vscode, ...args)).split('\n').filter(Boolean);
}

async function readWorkingFile(vscode: VSCodeInstance, file: string): Promise<string> {
	return readFile(path.join(vscode.electron.workspacePath, file), 'utf8');
}

type RepoState = {
	stashes: string[];
	stashedWorkingTree: string[];
	stashedIndex: string[];
	status: string[];
};

async function readRepoState(vscode: VSCodeInstance): Promise<RepoState> {
	const stashes = await readGitLines(vscode, 'stash', 'list', '--format=%gs');
	const diff = (to: string) => readGitLines(vscode, 'diff', '--name-status', '--no-renames', 'stash@{0}^1', to);
	return {
		stashes: stashes.map(s => s.replace(/^On [^:]+: /, '')),
		stashedWorkingTree: stashes.length ? await diff('stash@{0}') : [],
		stashedIndex: stashes.length ? await diff('stash@{0}^2') : [],
		status: await readGitLines(vscode, 'status', '--porcelain', '--no-renames', '--untracked-files=all'),
	};
}

async function expectRepoState(vscode: VSCodeInstance, expected: RepoState): Promise<void> {
	// KEEP: `expect.poll` fails at once when its callback throws, and git can fail while GitLens moves the stash ref
	await expect(async () => {
		expect(await readRepoState(vscode)).toEqual(expected);
	}).toPass({ timeout: MaxTimeout });
}

async function changeFile(vscode: VSCodeInstance, file: string, options?: { stage?: boolean }): Promise<void> {
	const git = new GitFixture(vscode.electron.workspacePath);
	await git.createFile(file, changed(file));
	if (options?.stage) {
		await git.stage(`:(literal)${file}`);
	}
}

async function resetRepo(vscode: VSCodeInstance): Promise<void> {
	await readGit(vscode, 'reset', '--hard', '--quiet');
	await readGit(vscode, 'clean', '-fd', '--quiet');
	await readGit(vscode, 'stash', 'clear');
}

type ScmRow = { file: string; state: 'Index Modified' | 'Index Renamed' | 'Index Deleted' | 'Modified' };

function scmRow(vscode: VSCodeInstance, { file, state }: ScmRow): Locator {
	const { base: name, dir } = path.posix.parse(file);
	const row = vscode.gitlens.sidebar.locator.locator(`.scm-view .monaco-list-row[aria-label^="${name}, ${state}"]`);
	const folder = dir.split('/').pop();
	return folder
		? row.filter({
				has: vscode.page.locator('.label-description', { hasText: new RegExp(`${escapeRegExp(folder)}$`) }),
			})
		: row;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function showSourceControl(vscode: VSCodeInstance, changes: ScmRow[]): Promise<void> {
	await vscode.gitlens.executeCommand('workbench.view.scm');
	// KEEP: Source Control lists the new changes only after an explicit refresh
	await vscode.gitlens.executeCommand('git.refresh');
	for (const change of changes) {
		await expect(scmRow(vscode, change)).toHaveCount(1, { timeout: MaxTimeout });
	}
}

async function focusStashInContextMenu(vscode: VSCodeInstance, selection: ScmRow[]): Promise<void> {
	const { page } = vscode;
	const [first, ...rest] = selection;
	const selected = vscode.gitlens.sidebar.locator.locator('.scm-view .monaco-list-row.selected');
	const items = page.locator('.context-view .action-item').filter({ visible: true });
	const focused = items.and(page.locator('.focused'));

	// KEEP: a right click intermittently opens no menu on Windsurf, and a click on a settling menu can hit a neighbour
	await expect(async () => {
		// KEEP: Escape without an open menu would clear the selection
		if (await items.first().isVisible()) {
			await page.keyboard.press('Escape');
			await expect(items).toHaveCount(0, { timeout: DefaultTimeout });
		}

		await scmRow(vscode, first).click({ timeout: DefaultTimeout });
		for (const row of rest) {
			await scmRow(vscode, row).click({ modifiers: ['ControlOrMeta'], timeout: DefaultTimeout });
		}
		await page.mouse.move(0, 0);
		await expect(selected).toHaveCount(selection.length, { timeout: DefaultTimeout });

		await page.keyboard.press('Shift+F10');
		await expect(items.first()).toBeVisible({ timeout: DefaultTimeout });
		let found = false;
		for (let i = 0, count = await items.count(); i < count * 2 && !found; i++) {
			await page.keyboard.press('ArrowDown');
			await expect(focused).toHaveCount(1, { timeout: DefaultTimeout });
			found = (await focused.innerText({ timeout: DefaultTimeout })).trim() === 'Stash Changes...';
		}
		expect(found, 'Stash Changes... in the context menu').toBe(true);
	}).toPass({ timeout: MaxTimeout * 3 });
}

async function stashFromSourceControl(
	vscode: VSCodeInstance,
	selection: ScmRow[],
	title: RegExp,
	message: string,
): Promise<void> {
	await focusStashInContextMenu(vscode, selection);
	// KEEP: outside the retried steps, since a second Enter could submit the stash message
	await vscode.page.keyboard.press('Enter');
	await submitStashMessage(vscode, title, message);
}

async function submitStashMessage(vscode: VSCodeInstance, title: RegExp, message: string): Promise<void> {
	const { quickPick } = vscode.gitlens;
	await quickPick.waitForVisible();
	await quickPick.waitForTitle(title);
	await quickPick.input.fill(message);
	await quickPick.input.press('Enter');
	await quickPick.waitForHidden();
}

test.describe('Stash selected files from Source Control', () => {
	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.quickPick.cancel();
		await vscode.gitlens.resetUI();
		await resetRepo(vscode);
	});

	test('stashes one of two staged files and leaves the other changes as they were (#6700)', async ({ vscode }) => {
		await changeFile(vscode, 'file1.txt', { stage: true });
		await changeFile(vscode, 'file2.txt', { stage: true });
		await changeFile(vscode, 'file3.txt');
		await showSourceControl(vscode, [
			{ file: 'file1.txt', state: 'Index Modified' },
			{ file: 'file2.txt', state: 'Index Modified' },
			{ file: 'file3.txt', state: 'Modified' },
		]);

		await stashFromSourceControl(
			vscode,
			[{ file: 'file1.txt', state: 'Index Modified' }],
			/^Push Stash.*file1\.txt.*Staged$/,
			'one staged file',
		);

		await expectRepoState(vscode, {
			stashes: ['one staged file'],
			stashedWorkingTree: ['M\tfile1.txt'],
			stashedIndex: ['M\tfile1.txt'],
			status: ['M  file2.txt', ' M file3.txt'],
		});
		expect(await readGit(vscode, 'show', 'stash@{0}:file1.txt')).toBe(changed('file1.txt'));
		expect(await readWorkingFile(vscode, 'file1.txt')).toBe(original('file1.txt'));
		expect(await readGit(vscode, 'show', ':file2.txt'), 'staged content').toBe(changed('file2.txt'));
		expect(await readWorkingFile(vscode, 'file2.txt')).toBe(changed('file2.txt'));
		expect(await readWorkingFile(vscode, 'file3.txt')).toBe(changed('file3.txt'));
	});

	test('stashes a staged rename and a staged deletion together with an unstaged file (#6743)', async ({ vscode }) => {
		await new GitFixture(vscode.electron.workspacePath).move('original.txt', 'renamed.txt');
		await readGit(vscode, 'rm', '--quiet', 'deleted.txt');
		await changeFile(vscode, 'file2.txt', { stage: true });
		await changeFile(vscode, 'file3.txt');
		const selection: ScmRow[] = [
			{ file: 'renamed.txt', state: 'Index Renamed' },
			{ file: 'deleted.txt', state: 'Index Deleted' },
			{ file: 'file3.txt', state: 'Modified' },
		];
		await showSourceControl(vscode, [...selection, { file: 'file2.txt', state: 'Index Modified' }]);

		await stashFromSourceControl(vscode, selection, /^Push Stash.*4 files$/, 'rename, deletion and edit');

		await expectRepoState(vscode, {
			stashes: ['rename, deletion and edit'],
			stashedWorkingTree: ['D\tdeleted.txt', 'M\tfile3.txt', 'D\toriginal.txt', 'A\trenamed.txt'],
			stashedIndex: ['D\tdeleted.txt', 'D\toriginal.txt', 'A\trenamed.txt'],
			status: ['M  file2.txt'],
		});
		expect(await readGit(vscode, 'show', 'stash@{0}:file3.txt')).toBe(changed('file3.txt'));
		expect(await readWorkingFile(vscode, 'original.txt')).toBe(original('original.txt'));
		expect(await readWorkingFile(vscode, 'deleted.txt')).toBe(original('deleted.txt'));
		expect(await readWorkingFile(vscode, 'file2.txt')).toBe(changed('file2.txt'));
	});

	test('stashes a file with brackets in its path without a file the brackets would match (#6744)', async ({
		vscode,
	}) => {
		await changeFile(vscode, 'app/[id]/page.tsx', { stage: true });
		await changeFile(vscode, 'app/i/page.tsx', { stage: true });
		await changeFile(vscode, 'file3.txt');
		await showSourceControl(vscode, [
			{ file: 'app/[id]/page.tsx', state: 'Index Modified' },
			{ file: 'app/i/page.tsx', state: 'Index Modified' },
			{ file: 'file3.txt', state: 'Modified' },
		]);

		await stashFromSourceControl(
			vscode,
			[{ file: 'app/[id]/page.tsx', state: 'Index Modified' }],
			/^Push Stash.*page\.tsx.*Staged$/,
			'bracket path',
		);

		await expectRepoState(vscode, {
			stashes: ['bracket path'],
			stashedWorkingTree: ['M\tapp/[id]/page.tsx'],
			stashedIndex: ['M\tapp/[id]/page.tsx'],
			status: ['M  app/i/page.tsx', ' M file3.txt'],
		});
		expect(await readWorkingFile(vscode, 'app/[id]/page.tsx')).toBe(original('app/[id]/page.tsx'));
		expect(await readWorkingFile(vscode, 'app/i/page.tsx')).toBe(changed('app/i/page.tsx'));
	});
});

test.describe('Stash a file from the Commit Graph working changes', () => {
	let dispose: (() => Promise<void>) | undefined;

	test.beforeAll(async ({ vscode }) => {
		const simulation = await vscode.gitlens.startSubscriptionSimulation({
			state: 6 /* SubscriptionState.Paid */,
			planId: 'pro',
			dismissOnboarding: true,
		});
		dispose = async () => {
			await simulation[Symbol.asyncDispose]();
		};
	});

	test.afterAll(async () => {
		await dispose?.();
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.quickPick.cancel();
		await vscode.gitlens.resetUI();
		await resetRepo(vscode);
	});

	function wipFile(graph: FrameLocator, file: string): Locator {
		return graph.locator('gl-details-wip-panel gl-tree-item').filter({ hasText: file });
	}

	async function showGraphWorkingChanges(vscode: VSCodeInstance, files: string[]): Promise<FrameLocator> {
		await vscode.gitlens.showCommitGraphView();
		await widenSideBarForGraph(vscode);
		const graph = await vscode.gitlens.graph.frame(MaxTimeout * 3);
		await waitForGraphRowsRendered(graph);
		await selectGraphWip(vscode, graph);
		await expect(graphDetailsRegion(graph, 'wip')).toBeVisible({ timeout: MaxTimeout });
		// KEEP: scroll and check together, since a scroll taken before the file list grows leaves its rows unmounted
		await expect(async () => {
			await scrollDetailsToFileTree(graph, DefaultTimeout);
			for (const file of files) {
				await expect(wipFile(graph, file)).toBeVisible({ timeout: DefaultTimeout });
			}
		}).toPass({ timeout: MaxTimeout * 3 });
		return graph;
	}

	async function stashFromGraph(
		vscode: VSCodeInstance,
		graph: FrameLocator,
		file: string,
		title: RegExp,
		message: string,
	): Promise<void> {
		await wipFile(graph, file).hover();
		await wipFile(graph, file).getByRole('button', { name: 'Stash Changes...' }).click();
		await submitStashMessage(vscode, title, message);
	}

	test('stashes only the chosen staged file and leaves the other staged file out of the stash (#6744)', async ({
		vscode,
	}) => {
		await changeFile(vscode, 'file1.txt', { stage: true });
		await changeFile(vscode, 'file2.txt', { stage: true });
		await changeFile(vscode, 'file3.txt');
		const graph = await showGraphWorkingChanges(vscode, ['file1.txt', 'file2.txt', 'file3.txt']);

		await stashFromGraph(vscode, graph, 'file1.txt', /^Push Stash.*file1\.txt/, 'one file from the graph');

		await expectRepoState(vscode, {
			stashes: ['one file from the graph'],
			stashedWorkingTree: ['M\tfile1.txt'],
			stashedIndex: ['M\tfile1.txt'],
			status: ['M  file2.txt', ' M file3.txt'],
		});
		expect(await readWorkingFile(vscode, 'file1.txt')).toBe(original('file1.txt'));
		expect(await readWorkingFile(vscode, 'file2.txt')).toBe(changed('file2.txt'));
		expect(await readWorkingFile(vscode, 'file3.txt')).toBe(changed('file3.txt'));
	});

	test('stashes both sides of a staged rename (#6743)', async ({ vscode }) => {
		await new GitFixture(vscode.electron.workspacePath).move('original.txt', 'renamed.txt');
		await changeFile(vscode, 'file2.txt', { stage: true });
		const graph = await showGraphWorkingChanges(vscode, ['renamed.txt', 'file2.txt']);

		await stashFromGraph(vscode, graph, 'renamed.txt', /^Push Stash/, 'rename from the graph');

		await expectRepoState(vscode, {
			stashes: ['rename from the graph'],
			stashedWorkingTree: ['D\toriginal.txt', 'A\trenamed.txt'],
			stashedIndex: ['D\toriginal.txt', 'A\trenamed.txt'],
			status: ['M  file2.txt'],
		});
		expect(await readWorkingFile(vscode, 'original.txt')).toBe(original('original.txt'));
	});
});
