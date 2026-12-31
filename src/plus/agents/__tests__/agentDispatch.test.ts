/* oxlint-disable no-template-curly-in-string */
import * as assert from 'node:assert';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Disposable, Pseudoterminal, Terminal } from 'vscode';
import { ConfigurationTarget, EventEmitter, window, workspace } from 'vscode';
import { writeAgentPromptFile } from '@env/agents/agentPromptFile.js';
import type { AgentDescriptor } from '../agentDescriptor.js';
import { getPromptFileCommandLine, pastePrompt, runAgent } from '../agentDispatch.js';

suite('pastePrompt', () => {
	let terminal: Terminal | undefined;

	teardown(() => {
		terminal?.dispose();
		terminal = undefined;
	});

	test('delivers the prompt to the terminal as one paste, with VS Code variable syntax left as written', async () => {
		let input = '';
		let received: (() => void) | undefined;
		const writeEmitter = new EventEmitter<string>();
		const pty: Pseudoterminal = {
			onDidWrite: writeEmitter.event,
			open: () => {},
			close: () => {},
			handleInput: data => {
				input += data;
				if (input.endsWith('\u001b[201~\r')) {
					received?.();
				}
			},
		};
		terminal = window.createTerminal({ name: 'GitLens pastePrompt test', pty: pty });

		const prompt = 'file: `${file}` and `${branch}`\nfileInCommit: `${file}` and `${id}` in ${workspaceFolder}';
		const done = new Promise<void>(resolve => (received = resolve));
		pastePrompt(terminal, prompt);
		await Promise.race([done, new Promise(resolve => setTimeout(resolve, 5000))]);

		assert.strictEqual(input, `\u001b[200~${prompt.replace(/\n/g, '\r')}\u001b[201~\r`);
	});
});

suite('runAgent — a CLI agent', () => {
	const cli = (executable: string, name = 'test'): AgentDescriptor => ({
		id: `cli:${executable}`,
		kind: 'cli',
		label: executable,
		agent: {
			name: name,
			displayName: executable,
			detected: true,
			executable: executable,
			mcpSupported: false,
			mcpInstalled: false,
			hooksSupported: false,
			hooksInstalled: false,
		},
	});
	const opened: Terminal[] = [];
	let listener: Disposable | undefined;

	setup(() => {
		listener = window.onDidOpenTerminal(t => opened.push(t));
	});

	teardown(() => {
		listener?.dispose();
		for (const t of opened.splice(0)) {
			t.dispose();
		}
	});

	test('fails, with the prompt kept, when the CLI exits before it takes the prompt', async () => {
		const result = await runAgent(cli('/bin/true'), 'the prompt');

		assert.strictEqual(result.success, false);
		assert.strictEqual(result.agentExited, true);
		assert.strictEqual(result.clipboardCopiedAsFallback, true);
	});

	test('fails, with the prompt kept, when the CLI exits on the paste', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitlens-agent-'));
		const executable = join(dir, 'exit-on-input');
		writeFileSync(executable, '#!/bin/sh\nread line\n');
		chmodSync(executable, 0o755);
		try {
			const result = await runAgent(cli(executable), 'the prompt');

			assert.strictEqual(result.success, false);
			assert.strictEqual(result.agentExited, true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('succeeds when the CLI is still running after the paste', async () => {
		const result = await runAgent(cli('/bin/cat'), 'the prompt');

		assert.strictEqual(result.success, true);
	});

	test('starts Claude Code with the prompt as its first message, read from a file it then removes', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitlens-test-'));
		const out = join(dir, 'argument');
		const executable = join(dir, 'claude');
		writeFileSync(executable, `#!/bin/sh\nprintf '%s' "$1" > '${out}'\nread line\n`);
		chmodSync(executable, 0o755);
		const prompt = 'Set up `origin`:\n- `file`: `${file}` and "${branch}" in $HOME\n- it\'s `$(id)` & more';
		const before = new Set(readdirSync(tmpdir()).filter(n => n.startsWith('gitlens-agent-')));
		try {
			const result = await runAgent(cli(executable, 'claude-cli'), prompt);

			assert.strictEqual(result.success, true);
			assert.ok(existsSync(out), 'the CLI was started with the prompt file');
			assert.strictEqual(readFileSync(out, 'utf8'), prompt);
			assert.deepStrictEqual(
				readdirSync(tmpdir()).filter(n => n.startsWith('gitlens-agent-') && !before.has(n)),
				[],
				'the prompt file is removed',
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('without shell integration, keeps the prompt file for a slow shell until the terminal closes', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitlens-test-'));
		const executable = join(dir, 'claude');
		writeFileSync(executable, '#!/bin/sh\nread line\n');
		chmodSync(executable, 0o755);
		const before = new Set(readdirSync(tmpdir()).filter(n => n.startsWith('gitlens-agent-')));
		const promptFiles = () => readdirSync(tmpdir()).filter(n => n.startsWith('gitlens-agent-') && !before.has(n));
		const settings = workspace.getConfiguration('terminal.integrated.shellIntegration');
		await settings.update('enabled', false, ConfigurationTarget.Global);
		try {
			const result = await runAgent(cli(executable, 'claude-cli'), 'the prompt');

			assert.strictEqual(result.success, true);
			assert.ok(opened[0].shellIntegration == null, 'the terminal has no shell integration');
			await new Promise(resolve => setTimeout(resolve, 6000));
			assert.strictEqual(promptFiles().length, 1, 'the prompt file is kept');

			const closed = new Promise<void>(resolve => {
				const closing = window.onDidCloseTerminal(() => {
					closing.dispose();
					resolve();
				});
			});
			opened[0].dispose();
			await closed;
			assert.deepStrictEqual(promptFiles(), [], 'the prompt file is removed');
		} finally {
			await settings.update('enabled', undefined, ConfigurationTarget.Global);
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

suite('writeAgentPromptFile', () => {
	test('writes no file for a prompt too long to be one argument', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}

		const file = await writeAgentPromptFile('é'.repeat(64 * 1024 - 1));
		assert.ok(file != null);
		file.dispose();

		assert.strictEqual(await writeAgentPromptFile('é'.repeat(64 * 1024)), undefined);
	});
});

suite('getPromptFileCommandLine', () => {
	test('quotes the executable and the path for POSIX shells and fish', () => {
		assert.strictEqual(
			getPromptFileCommandLine("/opt/it's/claude", 'zsh', '/tmp/a b/prompt.md'),
			`'/opt/it'\\''s/claude' "$(cat '/tmp/a b/prompt.md')"`,
		);
		assert.strictEqual(
			getPromptFileCommandLine("/opt/it's/claude", 'fish', '/tmp/a b/prompt.md'),
			`'/opt/it\\'s/claude' (cat '/tmp/a b/prompt.md' | string collect)`,
		);
	});

	test('has no command line for a shell it does not know', () => {
		assert.strictEqual(getPromptFileCommandLine('claude', 'pwsh', 'C:\\prompt.md'), undefined);
		assert.strictEqual(getPromptFileCommandLine('claude', undefined, '/tmp/prompt.md'), undefined);
	});
});
