/* oxlint-disable no-template-curly-in-string */
import * as assert from 'node:assert';
import type { Pseudoterminal, Terminal } from 'vscode';
import { EventEmitter, window } from 'vscode';
import { pastePrompt } from '../agentDispatch.js';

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
