import { workspace } from 'vscode';
import type { AIIgnore } from '@gitlens/ai/utils/aiIgnore.utils.js';
import { loadAIIgnore } from '@gitlens/ai/utils/aiIgnore.utils.js';
import type { Container } from '../../container.js';
import { configuration } from '../../system/-webview/configuration.js';

/**
 * Loads the AI ignore rules for a repository, with `gitlens.ai.exclude.files` as the base patterns.
 * Rejects with `AIIgnoreReadError` when an ignore file exists but can't be read, so nothing is sent.
 */
export function loadRepoAIIgnore(container: Container, repoPath: string): Promise<AIIgnore> {
	// Undefined on extension upgrade (VS Code bug), which falls back to core's defaults
	const excludeFiles = configuration.get('ai.exclude.files');

	return loadAIIgnore({
		repoPath: repoPath,
		patterns:
			excludeFiles != null
				? Object.entries(excludeFiles)
						.filter(([, enabled]) => enabled)
						.map(([pattern]) => pattern)
				: undefined,
		readFile: async fileName =>
			new TextDecoder().decode(
				await workspace.fs.readFile(container.git.getAbsoluteUri(`${repoPath}/${fileName}`)),
			),
	});
}
