import type { Disposable } from 'vscode';

export function writeAgentPromptFile(_prompt: string): Promise<(Disposable & { path: string }) | undefined> {
	return Promise.resolve(undefined);
}
