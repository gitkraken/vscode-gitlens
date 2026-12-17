import '../../../container.js';
import * as assert from 'node:assert';
import * as sinon from 'sinon';
import { EventEmitter, Uri } from 'vscode';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { ViewShowBranchComparison } from '../../../config.js';
import type { StoredBranchComparison } from '../../../constants.storage.js';
import { GitUri } from '../../../git/gitUri.js';
import type { WorktreesView } from '../../worktreesView.js';
import type { ViewNode } from '../abstract/viewNode.js';
import { CompareBranchNode } from '../compareBranchNode.js';
import type { ResultsFilesNode } from '../resultsFilesNode.js';

const owner = '/repo';
const folder = '/worktrees/feature';
const ownerHeadSha = 'a'.repeat(40);

type Worktree = { path: string | undefined };

suite('CompareBranchNode', () => {
	let sandbox: sinon.SinonSandbox;
	let calls: { repoPath: string; method: string; args: unknown[] }[];
	let watch: sinon.SinonStub;

	setup(async () => {
		sandbox = sinon.createSandbox();
		calls = [];
		watch = sandbox.stub().resolves(undefined);

		const { Container } = await import('../../../container.js');
		sandbox.stub(Container, 'instance').get(() => ({
			git: { getAbsoluteUri: (path: string) => Uri.file(path) },
		}));
	});

	teardown(() => {
		sandbox.restore();
	});

	function createNode(options: {
		current?: boolean;
		setting?: ViewShowBranchComparison;
		stored?: StoredBranchComparison;
		worktree?: Worktree;
	}): CompareBranchNode {
		const branch = {
			id: `${owner}|heads/feature`,
			name: 'feature',
			ref: 'feature',
			repoPath: owner,
			current: options.current ?? false,
		} as unknown as GitBranch;

		const storageId = `${branch.id}${branch.current ? '+current' : ''}`;
		const comparisons = options.stored != null ? { [storageId]: options.stored } : undefined;

		const record =
			(repoPath: string, method: string, result?: unknown) =>
			(...args: unknown[]) => {
				calls.push({ repoPath: repoPath, method: method, args: args });
				return Promise.resolve(result);
			};

		const view = {
			type: 'worktrees',
			visible: true,
			config: {},
			container: {
				storage: { getWorkspace: () => comparisons },
				git: {
					getRepository: () => undefined,
					getRepositoryService: (repoPath: string) => ({
						watch: watch,
						commits: {
							getLeftRightCommitCount: record(repoPath, 'count'),
							getLog: record(repoPath, 'log'),
						},
						diff: {
							getDiffStatus: record(repoPath, 'status', []),
							getChangedFilesCount: record(repoPath, 'stat'),
						},
						refs: {
							getMergeBase: record(repoPath, 'mergeBase', 'base'),
							validateReference: record(repoPath, 'validate', ownerHeadSha),
						},
					}),
				},
			},
			nodeState: { get: () => new Map(), getState: () => undefined },
			getNodeLastKnownLimit: () => undefined,
			onDidChangeVisibility: new EventEmitter().event,
			onDidChangeNodesCheckedState: new EventEmitter().event,
		} as unknown as WorktreesView;

		return new CompareBranchNode(
			new GitUri(Uri.file(owner), owner),
			view,
			{} as ViewNode,
			branch,
			options.setting ?? 'working',
			false,
			options.worktree,
		);
	}

	async function getMode(node: CompareBranchNode): Promise<string> {
		const { contextValue } = await Promise.resolve(node.getTreeItem());
		return contextValue!.includes('+working') ? 'working' : 'branch';
	}

	function stored(ref: string, type?: StoredBranchComparison['type']): StoredBranchComparison {
		return { ref: ref, notation: undefined, type: type };
	}

	test('only compares the working tree the node represents', async () => {
		const cases: [Parameters<typeof createNode>[0], string][] = [
			[{ worktree: { path: folder } }, 'working'],
			[{ worktree: { path: folder }, setting: 'branch' }, 'branch'],
			[{ worktree: { path: folder }, stored: stored('main', 'branch') }, 'working'],
			[{ worktree: { path: folder }, setting: 'branch', stored: stored('main', 'working') }, 'branch'],
			[{ worktree: { path: undefined }, current: true, stored: stored('main', 'working') }, 'branch'],
			[{ current: true }, 'working'],
			[{ current: false, stored: stored('main', 'working') }, 'branch'],
		];

		for (const [options, expected] of cases) {
			const node = createNode(options);
			assert.strictEqual(await getMode(node), expected, JSON.stringify(options));
			node.dispose();
		}
	});

	test('queries files in the worktree against a target resolved in the owner', async () => {
		const node = createNode({ worktree: { path: folder }, stored: stored('HEAD~2') });
		const children = await node.getChildren();

		assert.ok(calls.every(c => c.repoPath === owner));

		calls.length = 0;
		const files = children.find((c): c is ResultsFilesNode => c.is('results-files'))!;
		const comparison = await files.getFilesComparison();

		assert.deepStrictEqual(comparison, { files: [], repoPath: folder, ref1: ownerHeadSha, ref2: '' });
		assert.deepStrictEqual(
			calls.map(c => [c.repoPath, c.method, c.args[0]]),
			[
				[folder, 'status', ownerHeadSha],
				[folder, 'stat', ''],
			],
		);
		node.dispose();
	});

	test('uses committed refs in the owner when the worktree folder is unavailable', async () => {
		const node = createNode({ worktree: { path: undefined }, stored: stored('', 'working') });
		const children = await node.getChildren();
		const files = children.find((c): c is ResultsFilesNode => c.is('results-files'))!;

		assert.deepStrictEqual(await files.getFilesComparison(), {
			files: [],
			repoPath: owner,
			ref1: 'HEAD',
			ref2: 'feature',
		});
		assert.strictEqual(files.workingFilesUnavailable, true);
		assert.strictEqual(watch.called, false);
		node.dispose();
	});

	test('disposes a worktree watch that resolves after the node is disposed', async () => {
		let resolveWatch!: (watcher: unknown) => void;
		watch.returns(
			new Promise(resolve => {
				resolveWatch = resolve;
			}),
		);

		const node = createNode({ worktree: { path: folder }, stored: stored('main') });
		const item = Promise.resolve(node.getTreeItem());
		node.dispose();

		const dispose = sandbox.stub();
		resolveWatch({
			onDidChange: new EventEmitter().event,
			onDidChangeWorkingTree: new EventEmitter().event,
			dispose: dispose,
		});
		await item;
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.strictEqual(dispose.callCount, 1);
	});
});
