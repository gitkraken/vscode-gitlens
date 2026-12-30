import * as process from 'node:process';
import { canSignIn, createTmpDir } from '../baseTest.js';
import {
	decodeLaunchpadItems,
	decodeStartResult,
	expect,
	expectInWorktreesView,
	mcpTest,
	missingAzureLaunchpadItemDiagnosis,
	openWorktreesView,
	worktreesViewSettings,
} from '../fixtures/mcp.js';
import type { TestRepository } from '../fixtures/testRepository.js';
import {
	azureDevOpsTestRepository,
	bitbucketTestRepository,
	git,
	gitlensLogDiagnosis,
	localBranches,
	normalizePath,
	TestRepositoryClone,
	worktreePaths,
} from '../fixtures/testRepository.js';
import { quickInputSelector } from '../pageObjects/components/quickPick.js';
import { MaxTimeout } from '../timeouts.js';

const launchpadTitle = 'gitlens_launchpad returns the pull request';

// KEEP: this branch and the `prPath`s below are the fixture repositories' contract — neither host publishes a ref for the pull request's head
const prBranch = 'e2e/start-review-fixture';

const hosts: {
	integration: string;
	repository: TestRepository;
	repoUrlVariable: string;
	tokenSecret: string;
	prPath: string;
}[] = [
	{
		integration: 'Bitbucket',
		repository: bitbucketTestRepository,
		repoUrlVariable: 'E2E_BITBUCKET_REPO_URL',
		tokenSecret: 'GK_E2E_BITBUCKET_TOKEN',
		prPath: 'pull-requests/1',
	},
	{
		integration: 'Azure DevOps',
		repository: azureDevOpsTestRepository,
		repoUrlVariable: 'E2E_AZURE_DEVOPS_REPO_URL',
		tokenSecret: 'GK_E2E_AZURE_DEVOPS_TOKEN',
		prPath: 'pullrequest/136',
	},
];

mcpTest.use({ trace: 'off', video: 'off', screenshot: 'off' });

for (const { integration, repository, repoUrlVariable, tokenSecret, prPath } of hosts) {
	const prUrl = `${repository.url}/${prPath}`;
	const missing = [!repository.url && repoUrlVariable, !repository.token && tokenSecret].filter(Boolean).join(', ');
	const clone = new TestRepositoryClone(`[5106-${integration}]`, repository);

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
				signIn: { requiredIntegrations: [integration], simulateProIfLocked: true },
				userSettings: worktreesViewSettings,
				setup: async () => {
					if (missing) throw new Error(`Required (E2E_REQUIRE_SIGNIN) but not set: ${missing}`);

					return clone.createWithLinkedWorktree(await createTmpDir());
				},
			},
			{ scope: 'worker' },
		],
	});

	test.describe(`MCP — GitLens pull requests on ${integration} (signed in)`, { tag: '@signed-in' }, () => {
		test.describe.configure({ mode: 'serial', retries: 0 });
		test.slow();
		test.skip(!canSignIn(), 'GK_E2E_ACCESS_TOKEN_COOKIE is not set');
		test.skip(Boolean(missing) && !process.env.E2E_REQUIRE_SIGNIN, `Not set: ${missing}`);

		test.beforeEach(async ({ vscode }) => {
			await vscode.gitlens.resetUI();
			const sim = await vscode.gitlens.startSubscriptionSimulation();
			expect(sim.success, 'Pro simulation started').toBe(true);
		});

		test.afterEach(({ vscode }, testInfo) => {
			if (testInfo.status === testInfo.expectedStatus) return;
			// KEEP: Launchpad reads the whole account, so its log lines can name other projects in the public CI log
			if (testInfo.title === launchpadTitle) return;

			const lines = gitlensLogDiagnosis(vscode.electron.args);
			console.log(`[5106-${integration}] GitLens log after "${testInfo.title}":\n${lines.join('\n')}`);
		});

		test.afterAll(async ({ vscode }) => {
			await vscode.gitlens.stopSubscriptionSimulation().catch(() => {});
		});

		// KEEP: no fixtures, so the credential goes even when the worker failed to start or sign in
		test.afterAll(() => {
			clone.removeCredential();
		});

		test('gitlens_start_review checks out the pull request head in a worktree with its upstream, shown in the Worktrees view', async ({
			mcpClient,
			vscode,
		}) => {
			await openWorktreesView(vscode, clone.path!);
			const response = await mcpClient.callTool('gitlens_start_review', { directory: clone.path, pr_url: prUrl });
			const started = decodeStartResult(response);

			expect(started.prUrl, 'the reported pull request is the requested one').toBe(prUrl);
			expect(started.branchName, 'branch named after the pull request and its source branch').toBe(
				`pr/${prUrl.split('/').pop()}-${prBranch}`,
			);
			expect(localBranches(clone.path!), 'the branch now exists in git').toContain(started.branchName);

			expect(started.worktreePath, 'a worktree path is reported').toBeTruthy();
			expect(worktreePaths(clone.path!), 'git lists the reported worktree').toContain(
				normalizePath(started.worktreePath!),
			);
			expect(normalizePath(started.worktreePath!), 'the worktree is not the clone itself').not.toBe(
				normalizePath(clone.path!),
			);
			expect(git(started.worktreePath!, 'branch', '--show-current'), 'the worktree is on the review branch').toBe(
				started.branchName,
			);

			const prHead = git(clone.path!, 'ls-remote', 'origin', `refs/heads/${prBranch}`).split(/\s+/)[0];
			expect(prHead, `the host has the ${prBranch} branch (fixture)`).toMatch(/^[0-9a-f]{40}$/);
			expect(
				git(started.worktreePath!, 'rev-parse', 'HEAD'),
				'the worktree is at the tip of the source branch',
			).toBe(prHead);
			expect(
				git(started.worktreePath!, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'),
				'the review branch tracks the source branch on origin',
			).toBe(`origin/${prBranch}`);

			await expectInWorktreesView(vscode, clone.path!, started.branchName!);
			await expect(vscode.page.locator(quickInputSelector)).toBeHidden({ timeout: MaxTimeout });
		});

		test(launchpadTitle, async ({ mcpClient, vscode }) => {
			const { items, incomplete } = decodeLaunchpadItems(
				await mcpClient.callTool('gitlens_launchpad', { directory: clone.path }),
			);

			// KEEP: booleans only — a failure must not print the account's other items into the public CI log
			const item = items.find(i => i.url === prUrl);
			if (item == null && repository === azureDevOpsTestRepository) {
				const lines = await missingAzureLaunchpadItemDiagnosis(vscode, mcpClient, clone.path!, prUrl, items);
				console.log(`[5106-${integration}] Launchpad diagnosis:\n${lines.join('\n')}`);
			}
			expect(
				item != null,
				incomplete
					? `${prUrl} is among the items, but GitLens failed to load some integrations: check whether ${integration} answers`
					: `${prUrl} is among the items: it must be open and belong to the connected account`,
			).toBe(true);
			expect(typeof item!.group, 'the item carries its Launchpad group').toBe('string');
			expect(typeof item!.actionableCategory, 'the item carries its actionable category').toBe('string');
		});
	});
}
