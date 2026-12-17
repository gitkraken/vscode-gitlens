import * as assert from 'node:assert';
// KEEP: must load before the other imports, or the decorator registry hits an import cycle
import '../../container.js';
import * as sinon from 'sinon';
import type { GitBranch } from '@gitlens/git/models/branch.js';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import type { BranchCleanupDeleteRequest, BranchCleanupDeleteResult } from '@gitlens/git/utils/branchCleanup.utils.js';
import { getBranchCleanupItemSignature } from '@gitlens/git/utils/branchCleanup.utils.js';
import type { Container } from '../../container.js';
import { configuration } from '../../system/-webview/configuration.js';
import { BranchCleanupService } from '../branchCleanupService.js';
import type { GlRepository } from '../models/repository.js';

type BranchesResult = { values: GitBranch[] };
type RepositoryChangeListener = (e: {
	readonly repository: { readonly path: string };
	changed(...changes: RepositoryChange[]): boolean;
}) => void;
type TestableBranchCleanupService = {
	onConfigurationChanged(e: undefined): void;
};

type Harness = {
	readonly service: BranchCleanupService;
	readonly getBranches: Map<string, sinon.SinonStub<[], Promise<BranchesResult>>>;
	readonly changed: string[];
	readonly fireRepositoryChange: (repoPath: string, change: RepositoryChange) => void;
};

const repoA = '/repo-a';
const repoB = '/repo-b';

function makeHarness(sandbox: sinon.SinonSandbox): Harness {
	const getBranches = new Map<string, sinon.SinonStub<[], Promise<BranchesResult>>>();
	const repos = new Map<string, GlRepository>();
	const services = new Map<string, unknown>();
	for (const path of [repoA, repoB]) {
		const stub = sandbox.stub<[], Promise<BranchesResult>>().resolves({ values: [] });
		getBranches.set(path, stub);
		repos.set(path, { path: path, provider: { id: 'git' } } as unknown as GlRepository);
		services.set(path, {
			branches: {
				getBranches: stub,
				getDefaultBranchName: () => Promise.resolve(undefined),
			},
			remotes: { getRemotes: () => Promise.resolve([]) },
		});
	}

	let repositoryChangeListener: RepositoryChangeListener | undefined;
	const noopDisposable = { dispose: () => {} };
	const container = {
		git: {
			getRepository: (path: string) => repos.get(path),
			getRepositoryService: (path: string) => services.get(path),
			onDidChangeRepository: (listener: RepositoryChangeListener) => {
				repositoryChangeListener = listener;
				return noopDisposable;
			},
			onDidChangeRepositories: () => noopDisposable,
		},
		onDidChangeAgentStatus: () => noopDisposable,
	} as unknown as Container;

	const service = new BranchCleanupService(container);
	const changed: string[] = [];
	service.onDidChange(path => changed.push(path));

	return {
		service: service,
		getBranches: getBranches,
		changed: changed,
		fireRepositoryChange: (repoPath, change) => {
			repositoryChangeListener?.({
				repository: { path: repoPath },
				changed: (...changes) => changes.includes(change),
			});
		},
	};
}

const staleBranch = {
	name: 'feature/stale',
	sha: 'abc123',
	current: false,
	date: undefined,
	remote: false,
	upstream: { name: 'origin/feature/stale', missing: true },
} as unknown as GitBranch;

function makeDeleteRequest(scannedAt: number): BranchCleanupDeleteRequest {
	return {
		scannedAt: scannedAt,
		deleteRemotes: false,
		items: [{ type: 'branch', name: staleBranch.name, sha: staleBranch.sha!, signature: 'stale-signature' }],
	};
}

function deferBranches(stub: sinon.SinonStub<[], Promise<BranchesResult>>, values: GitBranch[] = []): () => void {
	let resolve!: (result: BranchesResult) => void;
	stub.onCall(stub.callCount).returns(
		new Promise<BranchesResult>(r => {
			resolve = r;
		}),
	);
	return () => resolve({ values: values });
}

suite('BranchCleanupService Test Suite', () => {
	let sandbox: sinon.SinonSandbox;
	let clock: sinon.SinonFakeTimers;
	let harness: Harness;

	setup(() => {
		sandbox = sinon.createSandbox();
		clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		harness = makeHarness(sandbox);
	});

	teardown(() => {
		harness.service.dispose();
		sandbox.restore();
	});

	test('a change in another repository does not discard a scan in progress', async () => {
		const resolve = deferBranches(harness.getBranches.get(repoA)!);
		const pending = harness.service.scan(repoA);

		harness.fireRepositoryChange(repoB, 'heads');
		resolve();
		const scan = await pending;

		assert.ok(scan != null);
		assert.strictEqual(harness.service.getLastScan(repoA), scan);
	});

	test('a change in the same repository discards a scan in progress', async () => {
		const resolve = deferBranches(harness.getBranches.get(repoA)!);
		const pending = harness.service.scan(repoA);

		harness.fireRepositoryChange(repoA, 'heads');
		resolve();
		const scan = await pending;

		assert.ok(scan != null);
		assert.strictEqual(harness.service.getLastScan(repoA), scan, 'the scan is still stored');

		await harness.service.getSummary(repoA);
		assert.strictEqual(harness.getBranches.get(repoA)!.callCount, 2, 'the summary was not taken from the scan');
	});

	test('a scan that straddles a change can still be deleted against', async () => {
		const resolve = deferBranches(harness.getBranches.get(repoA)!, [staleBranch]);
		const pending = harness.service.scan(repoA);

		harness.fireRepositoryChange(repoA, 'heads');
		resolve();
		const scan = await pending;
		assert.ok(scan != null);
		assert.strictEqual(scan.items.length, 1);

		const result = await harness.service.delete(repoA, makeDeleteRequest(scan.scannedAt));

		assert.strictEqual(result?.items[0].reason, 'changed', 'the item resolves against the stored scan');
	});

	test('a delete resolves against the scan it was built from when a newer scan exists', async () => {
		harness.getBranches.get(repoA)!.resolves({ values: [staleBranch] });
		const first = await harness.service.scan(repoA);
		clock.tick(10);
		harness.getBranches.get(repoA)!.resolves({ values: [] });
		const second = await harness.service.scan(repoA);
		assert.ok(first != null && second != null);
		assert.notStrictEqual(first.scannedAt, second.scannedAt);
		assert.strictEqual(harness.service.getLastScan(repoA), second);

		const result = await harness.service.delete(repoA, makeDeleteRequest(first.scannedAt));
		assert.strictEqual(result?.items[0].reason, 'changed', 'resolved against the first scan');
		assert.strictEqual(harness.service.getLastScan(repoA), second, 'the other scan is kept');

		const again = await harness.service.delete(repoA, makeDeleteRequest(first.scannedAt));
		assert.strictEqual(again?.items[0].reason, 'notScanned', 'the used scan is consumed');
	});

	test('only the most recent scans are kept per repository', async () => {
		harness.getBranches.get(repoA)!.resolves({ values: [staleBranch] });
		const scans = [];
		for (let i = 0; i < 5; i++) {
			scans.push(await harness.service.scan(repoA));
			clock.tick(10);
		}

		const oldest = await harness.service.delete(repoA, makeDeleteRequest(scans[0]!.scannedAt));
		assert.strictEqual(oldest?.items[0].reason, 'notScanned', 'the oldest scan was dropped');

		const kept = await harness.service.delete(repoA, makeDeleteRequest(scans[1]!.scannedAt));
		assert.strictEqual(kept?.items[0].reason, 'changed', 'the fourth most recent scan is kept');
	});

	test('a change in another repository keeps the summary and fires only for that repository', async () => {
		await harness.service.getSummary(repoA);
		await harness.service.getSummary(repoB);

		harness.fireRepositoryChange(repoB, 'heads');
		clock.tick(1000);

		assert.deepStrictEqual(harness.changed, [repoB]);

		await harness.service.getSummary(repoA);
		await harness.service.getSummary(repoB);
		assert.strictEqual(harness.getBranches.get(repoA)!.callCount, 1, 'the summary of A stays cached');
		assert.strictEqual(harness.getBranches.get(repoB)!.callCount, 2, 'the summary of B is collected again');
	});

	test('a change in the same repository clears its summary and fires for it', async () => {
		await harness.service.getSummary(repoA);

		harness.fireRepositoryChange(repoA, 'worktrees');
		clock.tick(1000);

		assert.deepStrictEqual(harness.changed, [repoA]);

		await harness.service.getSummary(repoA);
		assert.strictEqual(harness.getBranches.get(repoA)!.callCount, 2);
	});

	test('a configuration change resets every repository', async () => {
		sandbox.stub(configuration, 'changed').returns(true);
		await harness.service.getSummary(repoA);
		await harness.service.getSummary(repoB);
		const resolve = deferBranches(harness.getBranches.get(repoA)!);
		const pending = harness.service.scan(repoA);

		(harness.service as unknown as TestableBranchCleanupService).onConfigurationChanged(undefined);
		resolve();
		await pending;
		clock.tick(1000);

		assert.ok(harness.service.getLastScan(repoA) != null, 'the scan in progress is still stored');
		assert.deepStrictEqual(harness.changed.sort(), [repoA, repoB]);

		await harness.service.getSummary(repoB);
		assert.strictEqual(harness.getBranches.get(repoB)!.callCount, 2, 'the summary of B is collected again');
	});
});

suite('BranchCleanupService delete cancellation Test Suite', () => {
	const worktreePath = '/wt/done';
	const mainBranch = {
		name: 'main',
		refName: 'refs/heads/main',
		sha: 'main-sha',
		current: true,
		date: undefined,
		remote: false,
	} as unknown as GitBranch;
	const doneBranch = {
		name: 'feature/done',
		refName: 'refs/heads/feature/done',
		sha: 'done-sha',
		current: false,
		date: undefined,
		remote: false,
		upstream: { name: 'origin/feature/done', missing: false, remote: 'origin', remoteBranch: 'feature/done' },
	} as unknown as GitBranch;
	const doneUpstream = {
		name: 'origin/feature/done',
		refName: 'refs/remotes/origin/feature/done',
		sha: 'done-sha',
		current: false,
		date: undefined,
		remote: true,
	} as unknown as GitBranch;
	const doneWorktree = {
		type: 'branch',
		path: worktreePath,
		branchName: 'feature/done',
		sha: 'done-sha',
		opened: false,
		isDefault: false,
		prunable: false,
		locked: false,
	};

	let sandbox: sinon.SinonSandbox;
	let controller: AbortController;
	let deleteWorktree: sinon.SinonStub;
	let deleteReference: sinon.SinonStub;
	let deleteRemoteBranch: sinon.SinonStub;
	let service: BranchCleanupService;

	function setupService(worktrees: unknown[], extraBranches: GitBranch[] = [], defaultBranchName = 'main'): void {
		const svc = {
			branches: {
				getBranches: () =>
					Promise.resolve({ values: [mainBranch, doneBranch, doneUpstream, ...extraBranches] }),
				getDefaultBranchName: () => Promise.resolve(defaultBranchName),
				getMergedBranches: () =>
					Promise.resolve(new Set([doneBranch.refName, ...extraBranches.map(b => b.refName)])),
				getCurrentHead: () => Promise.resolve({ branch: 'main' }),
				deleteRemoteBranch: deleteRemoteBranch,
			},
			remotes: { getRemotes: () => Promise.resolve([{ name: 'origin' }]) },
			refs: {
				validateReference: () => Promise.resolve('done-sha'),
				deleteReference: deleteReference,
			},
			worktrees: { getWorktrees: () => Promise.resolve(worktrees), deleteWorktree: deleteWorktree },
		};
		const worktreeSvc = { status: { hasWorkingChanges: () => Promise.resolve(false) } };
		const noopDisposable = { dispose: () => {} };
		const container = {
			git: {
				getRepository: (path: string) =>
					path === repoA ? ({ path: path, provider: { id: 'git' } } as unknown as GlRepository) : undefined,
				getRepositoryService: (path: string) => (path === repoA ? svc : worktreeSvc),
				onDidChangeRepository: () => noopDisposable,
				onDidChangeRepositories: () => noopDisposable,
			},
			onDidChangeAgentStatus: () => noopDisposable,
		} as unknown as Container;
		service = new BranchCleanupService(container);
	}

	async function scanAndDelete(): Promise<BranchCleanupDeleteResult | undefined> {
		const scan = await service.scan(repoA);
		const item = scan?.items.find(i => i.name === doneBranch.name);
		assert.ok(scan != null && item != null, 'the merged branch is scanned');

		return service.delete(
			repoA,
			{
				scannedAt: scan.scannedAt,
				deleteRemotes: true,
				items: [
					{
						type: 'branch',
						name: item.name,
						sha: item.sha,
						worktreePath: item.worktree?.path,
						signature: getBranchCleanupItemSignature(item),
					},
				],
			},
			controller.signal,
		);
	}

	setup(() => {
		sandbox = sinon.createSandbox();
		controller = new AbortController();
		deleteWorktree = sandbox.stub().resolves();
		deleteReference = sandbox.stub().resolves();
		deleteRemoteBranch = sandbox.stub().resolves();
	});

	teardown(() => {
		service.dispose();
		sandbox.restore();
	});

	test('a merged branch that tracks the default branch on the remote is still offered', async () => {
		const fromMain = {
			name: 'feature/from-main',
			refName: 'refs/heads/feature/from-main',
			sha: 'from-main-sha',
			current: false,
			date: undefined,
			remote: false,
			upstream: { name: 'origin/main', missing: false, remote: 'origin', remoteBranch: 'main' },
		} as unknown as GitBranch;
		const originMain = {
			name: 'origin/main',
			refName: 'refs/remotes/origin/main',
			nameWithoutRemote: 'main',
			sha: 'main-sha',
			current: false,
			date: undefined,
			remote: true,
		} as unknown as GitBranch;
		setupService([], [fromMain, originMain], 'origin/main');

		const scan = await service.scan(repoA);
		const item = scan?.items.find(i => i.name === fromMain.name);
		assert.strictEqual(item?.kind, 'safe');
		assert.ok(item.reasons.includes('merged'));
		assert.strictEqual(
			scan?.items.find(i => i.name === mainBranch.name),
			undefined,
			'the default branch itself is never offered',
		);
	});

	test('a cancel during the worktree removal keeps the branch and reports the removed worktree', async () => {
		setupService([doneWorktree]);
		deleteWorktree.callsFake(() => {
			controller.abort();
			return Promise.resolve();
		});

		const result = await scanAndDelete();

		assert.strictEqual(deleteWorktree.callCount, 1);
		assert.deepStrictEqual(deleteWorktree.firstCall.args[1], { force: false, noRemoveFallback: true });
		assert.strictEqual(deleteReference.callCount, 0, 'the branch is not deleted after the cancel');
		assert.strictEqual(deleteRemoteBranch.callCount, 0);
		assert.strictEqual(result?.cancelled, true);
		assert.strictEqual(result.items[0].status, 'skipped');
		assert.strictEqual(result.items[0].reason, 'cancelled');
		assert.strictEqual(result.items[0].worktreeRemoved, true);
	});

	test('a cancel during the branch deletion leaves its upstream on the remote', async () => {
		setupService([]);
		deleteReference.callsFake(() => {
			controller.abort();
			return Promise.resolve();
		});

		const result = await scanAndDelete();

		assert.strictEqual(deleteReference.callCount, 1);
		assert.strictEqual(deleteRemoteBranch.callCount, 0, 'the upstream is not deleted after the cancel');
		assert.strictEqual(result?.cancelled, true);
		assert.strictEqual(result.items[0].status, 'deleted');
		assert.deepStrictEqual(result.items[0].remote, {
			name: 'origin/feature/done',
			status: 'skipped',
			reason: 'cancelled',
		});
	});

	test('without a cancel the branch and its upstream are deleted', async () => {
		setupService([]);

		const result = await scanAndDelete();

		assert.strictEqual(deleteReference.callCount, 1);
		assert.strictEqual(deleteRemoteBranch.callCount, 1);
		assert.strictEqual(result?.cancelled, false);
		assert.strictEqual(result.items[0].status, 'deleted');
		assert.strictEqual(result.items[0].remote?.status, 'deleted');
	});
});
