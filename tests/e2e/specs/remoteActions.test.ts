import { rm } from 'node:fs/promises';
import * as process from 'node:process';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { DefaultTimeout, MaxTimeout } from '../timeouts.js';

const file = 'file.txt';
const otherFile = 'other.txt';
const webRepoUrl = 'https://github.com/acme/widgets';
const clipboardSentinel = 'e2e-clipboard-sentinel';

let fileAddedSha: string;
let line4ChangedSha: string;

function content(changed: Record<number, string> = {}): string {
	return `${Array.from({ length: 6 }, (_, i) => `line ${i + 1}${changed[i + 1] ? ` ${changed[i + 1]}` : ''}`).join('\n')}\n`;
}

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
				'gitlens.advanced.quickPick.closeOnFocusOut': false,
			},
			setup: async () => {
				const repoDir = await createTmpDir();
				createdRepos.push(repoDir);
				const git = new GitFixture(repoDir);
				await git.init();

				await git.commit('Add file', file, content(), { date: '2024-01-10T12:00:00' });
				fileAddedSha = await git.getSha();
				await git.commit('Change line 4', file, content({ 4: 'changed' }), { date: '2024-02-10T12:00:00' });
				line4ChangedSha = await git.getSha();
				await git.commit('Add other file', otherFile, content(), { date: '2024-03-10T12:00:00' });

				await git.addRemote('origin', 'ssh://git@ssh.github.com:443/acme/widgets.git');
				await git.createRemoteBranch('origin', 'main');
				await git.setUpstream('main', 'origin/main');

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

async function copyUrl(
	vscode: VSCodeInstance,
	command: string,
	options?: { timeout?: number },
	...args: unknown[]
): Promise<string> {
	await vscode.gitlens.writeClipboard(clipboardSentinel);
	await vscode.gitlens.executeCommand(command, ...args);

	let copied = clipboardSentinel;
	await expect
		.poll(async () => (copied = await vscode.gitlens.readClipboard()), { timeout: options?.timeout ?? MaxTimeout })
		.not.toBe(clipboardSentinel);
	return copied;
}

async function openUrl(vscode: VSCodeInstance, command: string): Promise<string> {
	await vscode.gitlens.captureOpenExternal();
	await vscode.gitlens.writeClipboard(clipboardSentinel);
	await vscode.gitlens.executeCommand(command);
	await expect.poll(() => vscode.gitlens.getCapturedExternalUrls(), { timeout: MaxTimeout }).toHaveLength(1);

	const [url] = await vscode.gitlens.getCapturedExternalUrls();
	await vscode.page.waitForTimeout(DefaultTimeout);
	expect(await vscode.gitlens.getCapturedExternalUrls(), 'opens once').toEqual([url]);
	expect(await vscode.gitlens.readClipboard(), 'opening must not copy').toBe(clipboardSentinel);
	return url;
}

test.describe('Remote actions — a GitHub remote on its SSH-over-port-443 host', () => {
	test.describe.configure({ mode: 'serial' });

	test.beforeAll(async ({ vscode }) => {
		await vscode.gitlens.captureClipboard();
		// KEEP: a command run before GitLens has discovered the repository and its remotes is a silent no-op
		await expect(async () => {
			await copyUrl(vscode, 'gitlens.copyRemoteRepositoryUrl', { timeout: DefaultTimeout });
		}).toPass({ timeout: MaxTimeout * 3 });
	});

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.restoreOpenExternal();
		if (await vscode.gitlens.quickPick.isVisible()) {
			await vscode.gitlens.quickPick.cancel();
		}
	});

	test.afterAll(async ({ vscode }) => {
		await vscode.gitlens.closeAllEditors();
		await vscode.gitlens.restoreClipboard();
	});

	test('Copy Remote Repository URL links to the repository on github.com', async ({ vscode }) => {
		expect(await copyUrl(vscode, 'gitlens.copyRemoteRepositoryUrl')).toBe(webRepoUrl);
	});

	test('Copy Remote Commit URL links to the commit that last changed the current line', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 3);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteCommitUrl')).toBe(`${webRepoUrl}/commit/${line4ChangedSha}`);

		await vscode.gitlens.showFileAtLine(file, 1);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteCommitUrl')).toBe(`${webRepoUrl}/commit/${fileAddedSha}`);
	});

	test('Copy Remote File URL links to the current line at the last commit of the file', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 1);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteFileUrlToClipboard')).toBe(
			`${webRepoUrl}/blob/${line4ChangedSha}/${file}#L2`,
		);
	});

	test('Copy Remote File URL links to the selected lines', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 1);
		await vscode.gitlens.selectInActiveEditor(1, 2, 3, 4);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteFileUrlToClipboard')).toBe(
			`${webRepoUrl}/blob/${line4ChangedSha}/${file}#L2-L4`,
		);
	});

	test('a selection that ends at the start of a line leaves that line out of the range', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 1);
		await vscode.gitlens.selectInActiveEditor(1, 0, 4, 0);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteFileUrlToClipboard')).toBe(
			`${webRepoUrl}/blob/${line4ChangedSha}/${file}#L2-L4`,
		);
	});

	test('Copy Remote File URL without a range has no line anchor', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 1);
		await vscode.gitlens.selectInActiveEditor(1, 0, 3, 4);
		expect(await copyUrl(vscode, 'gitlens.copyRemoteFileUrlWithoutRange')).toBe(
			`${webRepoUrl}/blob/${line4ChangedSha}/${file}`,
		);
	});

	test('Copy Remote Branch URL links to the branch with an upstream', async ({ vscode }) => {
		await vscode.gitlens.writeClipboard(clipboardSentinel);
		void vscode.gitlens.executeCommand('gitlens.copyRemoteBranchUrl');

		const quickPick = vscode.gitlens.quickPick;
		await expect
			.poll(
				async () =>
					(await quickPick.isVisible()) || (await vscode.gitlens.readClipboard()) !== clipboardSentinel,
				{ timeout: MaxTimeout },
			)
			.toBe(true);
		if (await quickPick.isVisible()) {
			await quickPick.selectItem(/^main\s/);
		}

		await expect
			.poll(() => vscode.gitlens.readClipboard(), { timeout: MaxTimeout })
			.toBe(`${webRepoUrl}/tree/main`);
	});

	test('Open Repository on Remote opens the repository on github.com', async ({ vscode }) => {
		expect(await openUrl(vscode, 'gitlens.openRepoOnRemote')).toBe(webRepoUrl);
	});

	test('Open Commit on Remote opens the commit that last changed the current line', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 3);
		expect(await openUrl(vscode, 'gitlens.openCommitOnRemote')).toBe(`${webRepoUrl}/commit/${line4ChangedSha}`);
	});

	test('Open File on Remote opens the current line on the upstream branch', async ({ vscode }) => {
		await vscode.gitlens.showFileAtLine(file, 1);
		expect(await openUrl(vscode, 'gitlens.openFileOnRemote')).toBe(`${webRepoUrl}/blob/main/${file}#L2`);
	});

	test('Open Current Branch on Remote opens the current branch', async ({ vscode }) => {
		expect(await openUrl(vscode, 'gitlens.openCurrentBranchOnRemote')).toBe(`${webRepoUrl}/tree/main`);
	});
});
