import { rm } from 'node:fs/promises';
import * as process from 'node:process';
import type { Locator } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { MaxTimeout } from '../timeouts.js';

const file = 'file.txt';
const clipboardSentinel = 'e2e-clipboard-sentinel';

const remotes = [
	{ name: 'hub', url: 'https://github.com/acme/widgets.git' },
	{ name: 'lab', url: 'ssh://git@altssh.gitlab.com:443/acme/widgets.git' },
	{ name: 'bucket', url: 'ssh://git@altssh.bitbucket.org:443/acme/widgets.git' },
	{ name: 'azure', url: 'https://dev.azure.com/acme/widgets/_git/widgets' },
	{ name: 'custom', url: 'git@git.example.com:acme/widgets.git' },
] as const;

let sha: string;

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
				'gitlens.remotes': [{ domain: 'git.example.com', type: 'GitLab' }],
			},
			setup: async () => {
				const repoDir = await createTmpDir();
				createdRepos.push(repoDir);
				const git = new GitFixture(repoDir);
				await git.init();

				await git.commit('Add file', file, 'line 1\nline 2\nline 3\nline 4\nline 5\n');
				sha = await git.getSha();

				for (const remote of remotes) {
					await git.addRemote(remote.name, remote.url);
				}

				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

function remoteItem(vscode: VSCodeInstance, name: string): Locator {
	return vscode.gitlens.quickPick.locator
		.locator('.quick-input-list-entry')
		.filter({ has: vscode.page.locator('.label-description', { hasText: new RegExp(`^${name}$`) }) });
}

async function copyLines2To4(vscode: VSCodeInstance): Promise<void> {
	await vscode.gitlens.showFileAtLine(file, 1);
	await vscode.gitlens.selectInActiveEditor(1, 0, 3, 6);
	await vscode.gitlens.writeClipboard(clipboardSentinel);
	void vscode.gitlens.executeCommand('gitlens.copyRemoteFileUrlToClipboard');
}

async function copiedUrl(vscode: VSCodeInstance): Promise<string> {
	let copied = clipboardSentinel;
	await expect
		.poll(async () => (copied = await vscode.gitlens.readClipboard()), { timeout: MaxTimeout })
		.not.toBe(clipboardSentinel);
	return copied;
}

test.describe('Remote actions — a repository with remotes on several providers', () => {
	test.describe.configure({ mode: 'serial' });

	test.beforeAll(async ({ vscode }) => {
		await vscode.gitlens.captureClipboard();
	});

	test.afterEach(async ({ vscode }) => {
		if (await vscode.gitlens.quickPick.isVisible()) {
			await vscode.gitlens.quickPick.cancel();
		}
	});

	test.afterAll(async ({ vscode }) => {
		await vscode.gitlens.closeAllEditors();
		await vscode.gitlens.restoreClipboard();
	});

	test('Copy Remote File URL asks which remote to use and lists every remote', async ({ vscode }) => {
		await copyLines2To4(vscode);

		await vscode.gitlens.quickPick.waitForVisible();
		for (const remote of remotes) {
			await expect(remoteItem(vscode, remote.name)).toHaveCount(1);
		}
		await expect(vscode.gitlens.quickPick.locator.locator('.quick-input-list-entry')).toHaveCount(remotes.length);
	});

	const expected: { remote: (typeof remotes)[number]['name']; provider: string; url: () => string | RegExp }[] = [
		{ remote: 'hub', provider: 'GitHub', url: () => `https://github.com/acme/widgets/blob/${sha}/${file}#L2-L4` },
		{
			remote: 'lab',
			provider: 'GitLab on its SSH-over-port-443 host',
			url: () => `https://gitlab.com/acme/widgets/-/blob/${sha}/${file}#L2-4`,
		},
		{
			remote: 'bucket',
			provider: 'Bitbucket on its SSH-over-port-443 host',
			url: () =>
				new RegExp(`^https://bitbucket\\.org/acme/widgets/src/${sha}/file\\.txt#(?:file\\.txt|lines)-2:4$`),
		},
		{
			remote: 'custom',
			provider: 'a custom domain configured as GitLab',
			url: () => `https://git.example.com/acme/widgets/-/blob/${sha}/${file}#L2-4`,
		},
	];

	for (const { remote, provider, url } of expected) {
		test(`picking the ${provider} remote copies its file URL for the selected lines`, async ({ vscode }) => {
			await copyLines2To4(vscode);
			await remoteItem(vscode, remote).click({ position: { x: 1, y: 1 } });

			const expectedUrl = url();
			if (typeof expectedUrl === 'string') {
				expect(await copiedUrl(vscode)).toBe(expectedUrl);
			} else {
				expect(await copiedUrl(vscode)).toMatch(expectedUrl);
			}
		});
	}

	test('picking the Azure DevOps remote copies its file URL for the selected lines', async ({ vscode }) => {
		await copyLines2To4(vscode);
		await remoteItem(vscode, 'azure').click({ position: { x: 1, y: 1 } });

		const url = new URL(await copiedUrl(vscode));
		expect(`${url.origin}${url.pathname}`).toBe('https://dev.azure.com/acme/widgets/_git/widgets');
		expect(url.searchParams.get('path')?.replace(/^\//, '')).toBe(file);
		expect(url.searchParams.get('version')).toBe(`GC${sha}`);
		expect(url.searchParams.get('line')).toBe('2');
		expect(url.searchParams.get('lineEnd')).toBe('4');
	});

	test('Set as Default Remote copies with that remote, and later copies skip the picker', async ({ vscode }) => {
		await copyLines2To4(vscode);
		const lab = remoteItem(vscode, 'lab');
		await lab.hover();
		await lab.getByRole('button', { name: 'Set as Default Remote' }).click();

		const labUrl = `https://gitlab.com/acme/widgets/-/blob/${sha}/${file}#L2-4`;
		expect(await copiedUrl(vscode)).toBe(labUrl);

		await copyLines2To4(vscode);
		expect(await copiedUrl(vscode)).toBe(labUrl);
		expect(await vscode.gitlens.quickPick.isVisible()).toBe(false);
	});
});
