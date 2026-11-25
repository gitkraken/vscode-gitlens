import * as assert from 'assert';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Uri } from 'vscode';
import type { RepositoryIdentityDescriptor } from '@gitlens/git/models/repositoryIdentities.js';
import type { Container } from '../../../container.js';
import type { RepositoryLocationProvider } from '../../../git/location/repositorylocationProvider.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { RepositoryIdentityService } from '../repositoryIdentityService.js';

const remoteUrl = 'https://github.com/gitkraken/vscode-gitlens.git';
const identity: RepositoryIdentityDescriptor<string> = {
	name: 'vscode-gitlens',
	remote: { url: remoteUrl, domain: 'github.com', path: 'gitkraken/vscode-gitlens' },
};
const matchingRemote = { domain: 'github.com', path: 'gitkraken/vscode-gitlens' };
const otherRemote = { domain: 'github.com', path: 'someone/else' };

type FakeRepo = GlRepository & { remoteScans: number };

function createRepo(path: string, remote?: { domain: string; path: string }, opened = false): FakeRepo {
	const repo = {
		uri: Uri.file(path),
		opened: opened,
		remoteScans: 0,
		git: {
			remotes: {
				getRemotes: (options?: { filter?: (r: { matches: (d: string, p: string) => boolean }) => boolean }) => {
					repo.remoteScans++;
					if (remote == null) return Promise.resolve([]);

					const r = { matches: (d: string, p: string) => d === remote.domain && p === remote.path };
					return Promise.resolve(options?.filter == null || options.filter(r) ? [r] : []);
				},
			},
			refs: { isValidReference: () => Promise.resolve(false) },
		},
	};
	return repo as unknown as FakeRepo;
}

function createService(
	recorded: string[],
	registered: FakeRepo[],
	onDisk: FakeRepo[] = [],
): { service: RepositoryIdentityService; looked: string[]; opened: string[]; openedFlags: (boolean | undefined)[] } {
	const repositories = [...registered];
	const looked: string[] = [];
	const opened: string[] = [];
	const openedFlags: (boolean | undefined)[] = [];

	const getClosest = (uri: Uri): GlRepository | undefined => {
		let closest: FakeRepo | undefined;
		for (const repo of repositories) {
			const path = repo.uri.path;
			if (uri.path !== path && !uri.path.startsWith(`${path}/`)) continue;

			if (closest == null || path.length > closest.uri.path.length) {
				closest = repo;
			}
		}
		return closest;
	};

	const container = {
		git: {
			get repositories() {
				return repositories.values();
			},
			getRepository: (uri: Uri) => {
				looked.push(uri.path);
				return getClosest(uri);
			},
			getOrAddRepository: (uri: Uri, options?: { opened?: boolean }) => {
				opened.push(uri.path);
				openedFlags.push(options?.opened);
				const repo = onDisk.find(r => r.uri.path === uri.path);
				if (repo != null) {
					repositories.push(repo);
					return Promise.resolve(repo);
				}
				return Promise.resolve(getClosest(uri));
			},
		},
	} as unknown as Container;

	const locator = {
		getLocation: () => Promise.resolve(recorded),
		storeLocation: () => Promise.resolve(),
		dispose: () => {},
	} as unknown as RepositoryLocationProvider;

	return {
		service: new RepositoryIdentityService(container, locator),
		looked: looked,
		opened: opened,
		openedFlags: openedFlags,
	};
}

suite('RepositoryIdentityService Test Suite', () => {
	let root: string;

	setup(async () => {
		root = await mkdtemp(join(tmpdir(), 'gitlens-repo-identity-'));
	});

	teardown(async () => {
		await rm(root, { recursive: true, force: true });
	});

	async function existing(name: string): Promise<string> {
		const path = join(root, name);
		await mkdir(path, { recursive: true });
		return path;
	}

	function stale(name: string): string {
		return join(root, 'gone', name);
	}

	suite('getRepository', () => {
		test('falls back to an open clone with a matching remote when every recorded path is stale', async () => {
			const clone = createRepo(await existing('work/vscode-gitlens'), matchingRemote, true);
			const { service } = createService([stale('old'), stale('older')], [clone]);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, clone);
		});

		test('does not return the parent repo of a stale recorded path nested inside it', async () => {
			const parentPath = await existing('work/monorepo');
			const parent = createRepo(parentPath);
			const nested = join(parentPath, 'vendor', 'vscode-gitlens');

			const { service } = createService([nested], [parent]);
			assert.strictEqual(await service.getRepository(identity, { openIfNeeded: true }), undefined);

			const clone = createRepo(await existing('elsewhere/vscode-gitlens'), matchingRemote, true);
			const { service: withClone } = createService([nested], [parent, clone]);
			assert.strictEqual(await withClone.getRepository(identity, { openIfNeeded: true }), clone);
		});

		test('opens the first recorded path that exists when earlier ones are stale', async () => {
			const unrelated = createRepo(await existing('work/other'));
			const closedClone = createRepo(await existing('clones/vscode-gitlens'), matchingRemote);
			const { service, opened } = createService(
				[stale('vscode-gitlens'), closedClone.uri.fsPath],
				[unrelated],
				[closedClone],
			);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, closedClone);
			assert.deepStrictEqual(opened, [closedClone.uri.path]);
			assert.strictEqual(unrelated.remoteScans, 0);
		});

		test('returns a registered repo at a recorded path without scanning other repos', async () => {
			const other = createRepo(await existing('work/other'), matchingRemote);
			const recordedRepo = createRepo(await existing('work/vscode-gitlens'));
			const { service, opened } = createService([recordedRepo.uri.fsPath], [other, recordedRepo]);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, recordedRepo);
			assert.strictEqual(other.remoteScans, 0);
			assert.deepStrictEqual(opened, []);
		});

		test('prefers an existing closed recorded clone over an open clone found by remote', async () => {
			const openClone = createRepo(await existing('work/vscode-gitlens'), matchingRemote, true);
			const closedClone = createRepo(await existing('clones/vscode-gitlens'), matchingRemote);
			const { service } = createService([closedClone.uri.fsPath], [openClone], [closedClone]);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, closedClone);
			assert.strictEqual(openClone.remoteScans, 0);
		});

		test('returns undefined when recorded paths are stale and no open repo matches', async () => {
			const unrelated = createRepo(await existing('work/other'), otherRemote);
			const { service } = createService([stale('vscode-gitlens')], [unrelated]);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, undefined);
			assert.strictEqual(unrelated.remoteScans, 1);
		});

		test('skips a later recorded path whose repo has a different remote in favor of a matching open clone', async () => {
			const clone = createRepo(await existing('work/vscode-gitlens'), matchingRemote, true);
			const reused = createRepo(await existing('reused/folder'), otherRemote);
			const { service } = createService([stale('vscode-gitlens'), reused.uri.fsPath], [clone], [reused]);

			const repo = await service.getRepository(identity, { openIfNeeded: true });
			assert.strictEqual(repo, clone);

			const again = await service.getRepository(identity, { openIfNeeded: false });
			assert.strictEqual(again, clone);
		});

		test('accepts a later recorded path that is already open even when its remote does not match', async () => {
			const alias = createRepo(await existing('work/vscode-gitlens-alias'), otherRemote, true);
			const { service } = createService([stale('vscode-gitlens'), alias.uri.fsPath], [alias]);

			assert.strictEqual(await service.getRepository(identity, { openIfNeeded: false }), alias);
		});

		test('accepts a registered later recorded path that is closed when its remote matches', async () => {
			const other = createRepo(await existing('work/other'), matchingRemote, true);
			const closedClone = createRepo(await existing('clones/vscode-gitlens'), matchingRemote);
			const { service } = createService([stale('vscode-gitlens'), closedClone.uri.fsPath], [other, closedClone]);

			assert.strictEqual(await service.getRepository(identity, { openIfNeeded: false }), closedClone);
			assert.strictEqual(other.remoteScans, 0);
		});

		test('trusts the first recorded path when it is closed and its remote does not match', async () => {
			const openClone = createRepo(await existing('work/vscode-gitlens'), matchingRemote, true);
			const alias = createRepo(await existing('clones/vscode-gitlens-alias'), otherRemote);
			const { service } = createService([alias.uri.fsPath], [openClone], [alias]);

			assert.strictEqual(await service.getRepository(identity, { openIfNeeded: true }), alias);
		});

		test('rejects a later closed recorded path when the identity has no remote url', async () => {
			const providerOnly: RepositoryIdentityDescriptor<string> = {
				name: 'vscode-gitlens',
				provider: { id: 'github', repoDomain: 'gitkraken', repoName: 'vscode-gitlens' },
			};
			const closedClone = createRepo(await existing('clones/vscode-gitlens'), matchingRemote);
			const { service, opened } = createService(
				[stale('vscode-gitlens'), closedClone.uri.fsPath],
				[],
				[closedClone],
			);

			assert.strictEqual(await service.getRepository(providerOnly, { openIfNeeded: true }), undefined);
			assert.deepStrictEqual(opened, [closedClone.uri.path]);
		});

		test('registers probes closed and reopens only the accepted one when keepOpen is set', async () => {
			const reused = createRepo(await existing('reused/folder'), otherRemote);
			const closedClone = createRepo(await existing('clones/vscode-gitlens'), matchingRemote);
			const recorded = [stale('vscode-gitlens'), reused.uri.fsPath, closedClone.uri.fsPath];

			const kept = createService(recorded, [], [reused, closedClone]);
			assert.strictEqual(
				await kept.service.getRepository(identity, { openIfNeeded: true, keepOpen: true }),
				closedClone,
			);
			assert.deepStrictEqual(kept.opened, [reused.uri.path, closedClone.uri.path, closedClone.uri.path]);
			assert.deepStrictEqual(kept.openedFlags, [false, false, true]);

			const probed = createService(recorded, [], [reused, closedClone]);
			assert.strictEqual(await probed.service.getRepository(identity, { openIfNeeded: true }), closedClone);
			assert.deepStrictEqual(probed.openedFlags, [false, false]);
		});

		test('probes a duplicate recorded path once', async () => {
			const notARepo = await existing('not-a-repo');
			const { service, looked, opened } = createService([notARepo, notARepo], []);

			const repo = await service.getRepository(identity, { openIfNeeded: true });

			assert.strictEqual(repo, undefined);
			assert.deepStrictEqual(looked, [Uri.file(notARepo).path]);
			assert.deepStrictEqual(opened, [Uri.file(notARepo).path]);
		});

		test('never passes a stale recorded path to getOrAddRepository', async () => {
			const unregisteredParent = await existing('work/monorepo');
			const { service, opened } = createService(
				[stale('vscode-gitlens'), join(unregisteredParent, 'missing')],
				[],
			);

			await service.getRepository(identity, { openIfNeeded: true });

			assert.deepStrictEqual(opened, []);
		});
	});
});
