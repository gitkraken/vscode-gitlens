import * as assert from 'assert';
import { Uri } from 'vscode';
import type { GitGraph } from '@gitlens/git/models/graph.js';
import { GitWorktree } from '@gitlens/git/models/worktree.js';
import type { GraphPanelsServiceContext } from '../graphPanelsService.js';
import { GraphPanelsService } from '../graphPanelsService.js';

suite('GraphPanelsService worktrees panel', () => {
	const repoUri = Uri.file('/repo');
	const workspaceFolder = { uri: repoUri, name: 'repo' };

	function createWorktree(uri: Uri, branch: string, isDefault: boolean): GitWorktree {
		return new GitWorktree(
			isDefault,
			'branch',
			repoUri.fsPath,
			uri,
			false,
			false,
			'0123456789abcdef0123456789abcdef01234567',
			undefined,
			// VS Code resolves any path inside an open folder to that folder
			workspaceFolder,
			branch,
		);
	}

	test('only marks entries opened as a workspace folder as active', () => {
		const service = new GraphPanelsService({
			host: { id: 'gitlens.views.graph' },
			getPinnedRefId: () => undefined,
			getLastWorktreeChange: () => undefined,
		} as unknown as GraphPanelsServiceContext);
		const graph = {
			repoPath: repoUri.fsPath,
			remotes: new Map(),
			worktrees: [
				createWorktree(repoUri, 'main', true),
				createWorktree(Uri.joinPath(repoUri, '.worktrees', 'feat', 'a'), 'feat/a', false),
			],
		} as unknown as GitGraph;

		const { items } = service['getSidebarWorktrees'](graph, false);

		assert.deepStrictEqual(
			items
				.map(i => ({
					branch: i.name,
					opened: i.opened,
					active: i.context?.webviewItem.includes('+active') ?? false,
				}))
				.sort((a, b) => a.branch.localeCompare(b.branch)),
			[
				{ branch: 'feat/a', opened: false, active: false },
				{ branch: 'main', opened: true, active: true },
			],
		);
	});
});
