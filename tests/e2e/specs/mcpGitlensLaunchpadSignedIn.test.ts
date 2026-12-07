import * as process from 'node:process';
import { canSignIn, createTmpDir, GitFixture } from '../baseTest.js';
import type { McpMessage } from '../fixtures/mcp.js';
import { expect, mcpTest } from '../fixtures/mcp.js';

const prUrl = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(process.env.E2E_GITHUB_PR_URL ?? '')
	? process.env.E2E_GITHUB_PR_URL
	: undefined;

if (prUrl == null && process.env.E2E_REQUIRE_SIGNIN) {
	throw new Error('E2E_GITHUB_PR_URL is required (E2E_REQUIRE_SIGNIN) but not set to a GitHub PR URL');
}

const test = mcpTest.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			signIn: { requiredIntegrations: ['GitHub'] },
			// KEEP: a workspace of its own per worker — the MCP client finds its instance by workspace path
			setup: async () => {
				const repoDir = await createTmpDir();
				await new GitFixture(repoDir).init();
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

test.skip(!canSignIn(), 'GK_E2E_ACCESS_TOKEN_COOKIE is not set');
test.skip(prUrl == null, 'E2E_GITHUB_PR_URL is not set to a GitHub PR URL');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

type ToolResult = { content?: { text?: string }[]; isError?: boolean };
type LaunchpadItem = { id?: unknown; title?: unknown; url?: unknown; group?: unknown; actionableCategory?: unknown };

const launchpadRequiresPro = 'GitLens Pro is required to use Launchpad.';
const trialExpired = 4;

function decodeLaunchpadItems(response: McpMessage): LaunchpadItem[] {
	expect(
		response.error,
		`expected a result, got a JSON-RPC error: ${JSON.stringify(response.error)}`,
	).toBeUndefined();
	const result = response.result as ToolResult | undefined;
	const text = result?.content?.[0]?.text;
	// KEEP: printing a refusal is safe — it is GitLens' own error text, never the account's items
	expect(result?.isError === true, `the call succeeds; refusal=${result?.isError ? text : ''}`).toBe(false);
	expect(Boolean(text), 'the result carries text content').toBe(true);

	let envelope: { data?: { items?: unknown } } | undefined;
	try {
		envelope = JSON.parse(text!) as { data?: { items?: unknown } };
	} catch {
		// KEEP: the parse error would quote the payload, which can hold the account's items
	}
	expect(envelope != null, 'the result is a JSON envelope').toBe(true);
	const items = envelope?.data?.items;
	expect(Array.isArray(items), 'the payload carries an items array').toBe(true);
	return items as LaunchpadItem[];
}

test.describe('MCP — gitlens_launchpad (signed in)', { tag: '@signed-in' }, () => {
	test.describe.configure({ mode: 'serial', retries: 0 });
	test.slow();

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.stopSubscriptionSimulation().catch(() => {});
	});

	test('returns the account Launchpad items with Pro', async ({ mcpClient, vscode }) => {
		test.skip(mcpClient.ipcFilePath == null, mcpClient.ipcDiagnosis ?? 'No IPC discovery file for this instance');
		const sim = await vscode.gitlens.startSubscriptionSimulation();
		expect(sim.success, 'Pro simulation started').toBe(true);

		const items = decodeLaunchpadItems(
			await mcpClient.callTool('gitlens_launchpad', { directory: vscode.electron.workspacePath }),
		);

		// KEEP: the account's Launchpad changes on its own — follow only the fixture PR, and never print other items
		const item = items.find(i => i.url === prUrl);
		expect(item, `${prUrl} is among the returned items`).toBeDefined();
		expect(typeof item!.id, 'the item carries its id').toBe('string');
		expect(typeof item!.title, 'the item carries its title').toBe('string');
		expect(typeof item!.group, 'the item carries its Launchpad group').toBe('string');
		expect(typeof item!.actionableCategory, 'the item carries its actionable category').toBe('string');
	});

	test('refuses an account without Pro, even with an integration connected', async ({ mcpClient, vscode }) => {
		test.skip(mcpClient.ipcFilePath == null, mcpClient.ipcDiagnosis ?? 'No IPC discovery file for this instance');
		const sim = await vscode.gitlens.startSubscriptionSimulation({ state: trialExpired });
		expect(sim.success, 'expired trial simulated').toBe(true);

		const response = await mcpClient.callTool('gitlens_launchpad', { directory: vscode.electron.workspacePath });

		expect(response.error, `unexpected JSON-RPC error: ${JSON.stringify(response.error)}`).toBeUndefined();
		const result = response.result as ToolResult | undefined;
		const text = result?.content?.[0]?.text ?? '';
		// KEEP: boolean matchers only — a failure must not print the account's items into the public CI log
		expect(result?.isError === true, 'the call is refused').toBe(true);
		expect(text.trim() === launchpadRequiresPro, 'the refusal is exactly GitLens Pro access gate message').toBe(
			true,
		);
		// KEEP: an enveloped refusal would be the CLI's, not GitLens' access gate
		expect(/^\s*\{/.test(text), 'the refusal is relayed as plain text, not an envelope').toBe(false);
	});
});
