import { rmSync } from 'fs';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Disposable } from 'vscode';

export async function writeAgentPromptFile(prompt: string): Promise<(Disposable & { path: string }) | undefined> {
	const dir = await mkdtemp(join(tmpdir(), 'gitlens-agent-'));
	const path = join(dir, 'prompt.md');
	await writeFile(path, prompt, { encoding: 'utf8', mode: 0o600 });
	return { path: path, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
