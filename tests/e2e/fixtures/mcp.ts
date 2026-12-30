import * as process from 'node:process';
import { expect } from '@playwright/test';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, GitFixture } from '../baseTest.js';
import type { McpMessage, McpReadiness } from '../helpers/mcpHelper.js';
import { findGkCliFromArgs, McpClient, readIpcDiscoveryFile, waitForMcpReady } from '../helpers/mcpHelper.js';
import { MaxTimeout } from '../timeouts.js';
import {
	azureLaunchpadDiagnosis,
	describeLaunchpadItems,
	describePullRequestLookup,
	localTime,
	runDiagnosis,
} from './signedInDiagnosis.js';
import { gitlensLogFiles, worktreeBranches } from './testRepository.js';

export type {
	IpcDiscoveryData,
	McpConfigResult,
	McpMessage,
	McpClient,
	McpToolDefinition,
} from '../helpers/mcpHelper.js';
export { readIpcDiscoveryFile } from '../helpers/mcpHelper.js';
export { expect };

interface McpFixtures {
	/** Ready-to-use McpClient for the current VS Code worker instance. */
	mcpClient: McpClient;
}

interface McpWorkerFixtures {
	/** MCP preconditions for this worker's editor instance, resolved once. */
	mcpReadiness: McpReadiness;
}

/**
 * Extended Playwright test fixture that provides a McpClient.
 *
 * Each worker gets its own temp git repo (via setup callback) so the
 * IPC discovery file can be matched by workspacePaths — avoiding PID
 * mismatch between Electron main and extension host processes.
 */
export const mcpTest = base.extend<McpFixtures, McpWorkerFixtures>({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],

	// Worker-scoped, like the editor it describes: both preconditions are properties of the running
	// instance, not of a test, and waiting on them is the expensive part. Resolving them per test would
	// make an environment that never publishes a discovery file pay the full budget on every single
	// test and leave each one too little of its timeout for the call it was going to make.
	mcpReadiness: [
		async ({ vscode }, use) => {
			const gkPath = findGkCliFromArgs(vscode.electron.args);

			// One shared budget for both waits, so a slow editor cannot spend it all on the install and
			// leave the discovery wait to fail anonymously.
			await use(await waitForMcpReady(gkPath, vscode.electron.workspacePath));
		},
		{ scope: 'worker' },
	],

	mcpClient: async ({ mcpReadiness }, use) => {
		await use(new McpClient(mcpReadiness.gkPath, mcpReadiness.ipcFilePath, 'vscode', mcpReadiness.ipcDiagnosis));
	},
});

type ToolResult = { content?: { text?: string }[]; isError?: boolean };
export type StartResult = { branchName?: string; worktreePath?: string; prUrl?: string; prTitle?: string };

// KEEP: unwrap until `branchName` — the CLI's nesting depth (text → data → stdout on 3.1.x) is not pinned
export function decodeStartResult(response: McpMessage): StartResult {
	expect(
		response.error,
		`expected a result, got a JSON-RPC error: ${JSON.stringify(response.error)}`,
	).toBeUndefined();
	const result = response.result as ToolResult | undefined;
	const text = result?.content?.[0]?.text;
	expect(result?.isError, `expected success; text=${text}`).not.toBe(true);
	expect(text, 'result should carry text content').toBeTruthy();

	let value: unknown = text;
	for (let depth = 0; depth < 6; depth++) {
		if (typeof value === 'string') {
			try {
				value = JSON.parse(value);
			} catch {
				break;
			}
			continue;
		}
		if (value != null && typeof value === 'object') {
			if ('branchName' in value) return value as StartResult;

			const next = (value as { data?: unknown; stdout?: unknown }).data ?? (value as { stdout?: unknown }).stdout;
			if (next === undefined) break;

			value = next;
			continue;
		}
		break;
	}
	throw new Error(`no branchName in the start result: ${text}`);
}

// KEEP: the default tree layout splits a branch name at its slashes into folders
export const worktreesViewSettings = { 'gitlens.views.worktrees.branches.layout': 'list' };

// KEEP: before the call — a view first loaded after it lists the worktree regardless
export async function openWorktreesView(vscode: VSCodeInstance, repo: string): Promise<void> {
	await vscode.gitlens.showWorktreesView();
	await expect(vscode.gitlens.gitlensViewTreeView, 'the Worktrees view renders').toBeVisible({
		timeout: MaxTimeout * 3,
	});
	// KEEP: the tree renders only the rows that fit, and the GitLens pane shares Source Control with other panes
	await vscode.gitlens.collapseOtherSideBarPanes();
	await expect
		.poll(async () => (await vscode.gitlens.getWorktreeNames()).sort(), {
			message: 'the Worktrees view lists the worktrees git has before the call',
			timeout: MaxTimeout * 3,
		})
		.toEqual(worktreeBranches(repo).sort());
}

export async function expectInWorktreesView(vscode: VSCodeInstance, repo: string, branchName: string): Promise<void> {
	const branches = worktreeBranches(repo);
	expect(branches, 'git lists the new worktree').toContain(branchName);
	await expect
		.poll(async () => (await vscode.gitlens.getWorktreeNames()).sort(), {
			message: 'the open Worktrees view picks up the new worktree',
			timeout: MaxTimeout * 3,
		})
		.toEqual(branches.sort());
}

export type LaunchpadItem = {
	id?: unknown;
	title?: unknown;
	url?: unknown;
	group?: unknown;
	actionableCategory?: unknown;
};

export function decodeLaunchpadItems(response: McpMessage): { items: LaunchpadItem[]; incomplete: boolean } {
	expect(
		response.error,
		`expected a result, got a JSON-RPC error: ${JSON.stringify(response.error)}`,
	).toBeUndefined();
	const result = response.result as ToolResult | undefined;
	const text = result?.content?.[0]?.text;
	// KEEP: fixed messages only — the response text can hold the account's items, even with the error flag set
	expect(result?.isError === true, 'the call succeeds').toBe(false);
	expect(Boolean(text), 'the result carries text content').toBe(true);

	let envelope: { data?: { items?: unknown; warning?: unknown } } | undefined;
	try {
		envelope = JSON.parse(text!) as { data?: { items?: unknown; warning?: unknown } };
	} catch {
		// KEEP: the parse error would quote the payload, which can hold the account's items
	}
	expect(envelope != null, 'the result is a JSON envelope').toBe(true);
	const items = envelope?.data?.items;
	expect(Array.isArray(items), 'the payload carries an items array').toBe(true);
	return { items: items as LaunchpadItem[], incomplete: envelope?.data?.warning != null };
}

export async function missingAzureLaunchpadItemDiagnosis(
	vscode: VSCodeInstance,
	mcpClient: McpClient,
	directory: string,
	prUrl: string,
	items: LaunchpadItem[],
): Promise<string[]> {
	const failedAt = localTime();
	const lines = await runDiagnosis(
		[
			{ label: 'failed answer', run: () => describeLaunchpadItems(items, prUrl) },
			{
				label: 'Launchpad asked again',
				limit: 40_000,
				stateful: true,
				run: async signal => {
					const reloaded = await vscode.gitlens.reloadLaunchpad(signal);
					signal.throwIfAborted();
					const again = decodeLaunchpadItems(
						await mcpClient.callTool('gitlens_launchpad', { directory: directory }),
					);
					return [
						reloaded
							? 'after a requested reload'
							: 'possibly from the cache: the reload command is not registered',
						describeLaunchpadItems(again.items, prUrl),
						again.incomplete
							? 'the answer warns that some integrations failed'
							: 'the answer has no warning about failed integrations, but the gk CLI can leave it out: see the log',
					];
				},
			},
			// KEEP: after the second read — a refused lookup makes GitLens renew the session, which could repair that read
			{
				label: 'lookup by URL',
				stateful: true,
				run: signal => lookUpPullRequest(mcpClient.ipcFilePath, prUrl, signal),
			},
			{
				label: 'Azure DevOps, Launchpad and integration sync in the GitLens log',
				run: () => azureLaunchpadDiagnosis(gitlensLogFiles(vscode.electron.args)),
			},
		],
		60_000,
	);
	return [`failed at ${failedAt}`, ...lines];
}

async function lookUpPullRequest(ipcFilePath: string | undefined, prUrl: string, signal: AbortSignal): Promise<string> {
	const ipc = ipcFilePath != null ? readIpcDiscoveryFile(ipcFilePath) : undefined;
	if (ipc == null) return '<no IPC discovery file>';

	const response = await fetch(`${ipc.address}/mcp/launchpad/item`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${ipc.token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({ args: [prUrl] }),
		signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
	});
	return describePullRequestLookup(response.status, await response.text());
}
