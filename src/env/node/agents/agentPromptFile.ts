import { rmSync } from 'fs';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Disposable } from 'vscode';
import { isWindows } from '../platform.js';

// SEE: Linux caps one argument at 128 KiB, execve(2); Windows a whole command line at 32,767 characters, CreateProcess
const maxArgumentBytes = isWindows ? 30 * 1024 : 128 * 1024;

export async function writeAgentPromptFile(prompt: string): Promise<(Disposable & { path: string }) | undefined> {
	if (Buffer.byteLength(prompt, 'utf8') >= maxArgumentBytes) return undefined;

	const dir = await mkdtemp(join(tmpdir(), 'gitlens-agent-'));
	const path = join(dir, 'prompt.md');
	await writeFile(path, prompt, { encoding: 'utf8', mode: 0o600 });
	return { path: path, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
