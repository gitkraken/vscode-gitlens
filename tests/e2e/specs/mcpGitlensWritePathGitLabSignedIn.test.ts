import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as process from 'node:process';
import { canSignIn, createTmpDir } from '../baseTest.js';
import {
	decodeStartResult,
	expect,
	expectInWorktreesView,
	mcpTest,
	openWorktreesView,
	worktreesViewSettings,
} from '../fixtures/mcp.js';
import {
	git,
	gitlabTestRepository,
	gitlensLogDiagnosis,
	localBranches,
	normalizePath,
	TestRepositoryClone,
	worktreePaths,
} from '../fixtures/testRepository.js';
import { quickInputSelector } from '../pageObjects/components/quickPick.js';
import { MaxTimeout } from '../timeouts.js';

const repoUrl = /^https:\/\/gitlab\.com(\/(?!(-|\.{1,2})(\/|$))[\w.-]+){2,}(?<!\.git)$/.test(
	gitlabTestRepository.url ?? '',
)
	? gitlabTestRepository.url
	: undefined;

// KEEP: the fixture project's contract — open issue #1 and merge request !1 from a branch of the project itself
const issueIid = '1';
const mrIid = '1';
// HACK: the `/-/work_items/<iid>` form only — Start Work doesn't find `/-/issues/<iid>` (#6554)
const issueUrl = `${repoUrl}/-/work_items/${issueIid}`;
const mrUrl = `${repoUrl}/-/merge_requests/${mrIid}`;

const clone = new TestRepositoryClone('[5106-gitlab]', gitlabTestRepository);

const test = mcpTest.extend<object, { cloneCleanup: void }>({
	cloneCleanup: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright fixtures declare their dependencies by destructuring
		async ({}, use) => {
			await use();
			await clone.remove();
		},
		{ scope: 'worker', auto: true },
	],
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			signIn: { requiredIntegrations: ['GitLab'] },
			userSettings: worktreesViewSettings,
			setup: async () => clone.createWithLinkedWorktree(await createTmpDir()),
		},
		{ scope: 'worker' },
	],
});

if (repoUrl == null && process.env.E2E_REQUIRE_SIGNIN) {
	throw new Error(
		'E2E_GITLAB_REPO_URL is required (E2E_REQUIRE_SIGNIN) but not set to a canonical GitLab.com project URL',
	);
}

test.skip(!canSignIn(), 'GK_E2E_ACCESS_TOKEN_COOKIE is not set');
test.skip(repoUrl == null, 'E2E_GITLAB_REPO_URL is not set to a canonical GitLab.com project URL');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

function recordedRepositoryKeys(electronArgs: string[]): string[] {
	const userDataDir = electronArgs.find(a => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
	if (userDataDir == null) return [];

	try {
		const file = path.join(path.dirname(userDataDir), 'xdg-data', 'gk', 'repoMapping.json');
		return Object.keys(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
	} catch (ex) {
		return [`<repoMapping.json not read: ${ex instanceof Error ? ex.name : 'error'}>`];
	}
}

test.describe('MCP — GitLens write path on GitLab (signed in, integration-backed)', { tag: '@signed-in' }, () => {
	test.describe.configure({ mode: 'serial', retries: 0 });
	test.slow();

	test.beforeEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test.afterEach(({ vscode }, testInfo) => {
		if (testInfo.status === testInfo.expectedStatus) return;

		const lines = gitlensLogDiagnosis(vscode.electron.args);
		console.log(`[5106-gitlab] GitLens log after "${testInfo.title}":\n${lines.join('\n')}`);
	});

	test.afterAll(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation().catch(() => {});
	});

	// KEEP: no fixtures, so the credential goes even when the worker failed to start or sign in
	test.afterAll(() => {
		clone.removeCredential();
	});

	test('gitlens_start_review checks out the merge request head in a worktree with its upstream, shown in the Worktrees view', async ({
		mcpClient,
		vscode,
	}) => {
		const sim = await vscode.gitlens.startSubscriptionSimulation();
		expect(sim.success, 'Pro simulation started').toBe(true);

		await openWorktreesView(vscode, clone.path!);
		const response = await mcpClient.callTool('gitlens_start_review', { directory: clone.path, pr_url: mrUrl });
		const started = decodeStartResult(response);

		expect(started.branchName, 'branch named after the merge request').toMatch(new RegExp(`^pr/${mrIid}-`));
		expect(started.prUrl, 'the reported merge request is the requested one').toBe(mrUrl);
		expect(localBranches(clone.path!), 'the branch now exists in git').toContain(started.branchName);

		expect(started.worktreePath, 'a worktree path is reported').toBeTruthy();
		expect(worktreePaths(clone.path!), 'git lists the reported worktree').toContain(
			normalizePath(started.worktreePath!),
		);
		expect(normalizePath(started.worktreePath!), 'the worktree is not the clone itself').not.toBe(
			normalizePath(clone.path!),
		);

		const mrHead = git(clone.path!, 'ls-remote', 'origin', `refs/merge-requests/${mrIid}/head`).split(/\s+/)[0];
		expect(mrHead, 'the host publishes the merge request head').toMatch(/^[0-9a-f]{40}$/);
		expect(git(started.worktreePath!, 'rev-parse', 'HEAD'), 'the worktree is at the merge request head').toBe(
			mrHead,
		);
		const mrBranches = git(clone.path!, 'ls-remote', '--heads', 'origin')
			.split('\n')
			.filter(l => l.startsWith(mrHead))
			.map(l => `origin/${l.split(/\s+/)[1].slice('refs/heads/'.length)}`);
		expect(mrBranches, 'exactly one origin branch is at the merge request head (fixture)').toHaveLength(1);
		expect(
			git(started.worktreePath!, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'),
			'the review branch tracks the source branch on origin',
		).toBe(mrBranches[0]);
		expect(started.branchName, 'branch named after the merge request and its source branch').toBe(
			`pr/${mrIid}-${mrBranches[0].slice('origin/'.length)}`,
		);
		expect(git(started.worktreePath!, 'branch', '--show-current'), 'the worktree is on the review branch').toBe(
			started.branchName,
		);

		await expectInWorktreesView(vscode, clone.path!, started.branchName!);
		await expect(vscode.page.locator(quickInputSelector)).toBeHidden({ timeout: MaxTimeout });
	});

	test('gitlens_start_work creates the issue branch and its worktree, shown in the Worktrees view', async ({
		mcpClient,
		vscode,
	}) => {
		const sim = await vscode.gitlens.startSubscriptionSimulation();
		expect(sim.success, 'Pro simulation started').toBe(true);

		// HACK: until #6553, Start Work finds an open clone for a GitLab issue only once GitLens has recorded its location
		await expect
			.poll(() => recordedRepositoryKeys(vscode.electron.args), {
				message: 'GitLens records the clone location',
				timeout: 60_000,
			})
			.toContain(`gitlab/${new URL(repoUrl!).pathname.slice(1)}`);

		const before = localBranches(clone.path!);
		await openWorktreesView(vscode, clone.path!);
		const response = await mcpClient.callTool('gitlens_start_work', { directory: clone.path, issue_url: issueUrl });
		const started = decodeStartResult(response);

		expect(started.branchName, 'branch named after the issue').toMatch(new RegExp(`^${issueIid}-`));
		expect(before, 'the branch did not exist before').not.toContain(started.branchName);
		expect(localBranches(clone.path!), 'the branch now exists in git').toContain(started.branchName);

		expect(started.worktreePath, 'a worktree path is reported').toBeTruthy();
		expect(worktreePaths(clone.path!), 'git lists the reported worktree').toContain(
			normalizePath(started.worktreePath!),
		);
		expect(normalizePath(started.worktreePath!), 'the worktree is not the clone itself').not.toBe(
			normalizePath(clone.path!),
		);
		expect(git(started.worktreePath!, 'branch', '--show-current'), 'the worktree is on the new branch').toBe(
			started.branchName,
		);
		expect(git(started.worktreePath!, 'rev-parse', 'HEAD'), 'the issue branch starts from the default branch').toBe(
			git(clone.path!, 'rev-parse', 'refs/remotes/origin/HEAD'),
		);

		await expectInWorktreesView(vscode, clone.path!, started.branchName!);
		await expect(vscode.page.locator(quickInputSelector)).toBeHidden({ timeout: MaxTimeout });
	});
});
