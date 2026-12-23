/* oxlint-disable no-template-curly-in-string */
import * as assert from 'node:assert';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Disposable, Pseudoterminal, Terminal } from 'vscode';
import { EventEmitter, window } from 'vscode';
import type { AgentDescriptor } from '../agentDescriptor.js';
import { pastePrompt, runAgent } from '../agentDispatch.js';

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
	const cli = (executable: string): AgentDescriptor => ({
		id: `cli:${executable}`,
		kind: 'cli',
		label: executable,
		agent: {
			name: 'test',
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
});
