import * as assert from 'node:assert';
// Imported for its side effect, FIRST and deliberately — see agentStatusService.test.ts: letting
// container initialize first breaks the decorator-registry import cycle.
import '../../../../container.js';
import { Uri } from 'vscode';
import { GitError } from '@gitlens/git-cli/exec/git.js';
import { InvalidGitConfigError, UnableToFindGitError } from '@gitlens/git-cli/exec/locator.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { GlCliGitProvider } from '../cliGitProvider.js';

type ScmSearch = (folderUri: Uri, silent?: boolean) => Promise<unknown[]>;

// Exercised against a minimal fake `this`, since constructing the provider needs a real Container. That couples these
// tests to private member names, which a rename breaks noisily.
suite('GlCliGitProvider discovery', () => {
	test('a repository whose git dir gets no answer is skipped, without failing the rest of the search', async () => {
		const folder = Uri.file('/workspace');
		const stalled = Uri.file('/workspace/stalled');
		const healthy = Uri.file('/workspace/healthy');
		const gitDir = { uri: Uri.file('/workspace/healthy/.git') };
		const added: Uri[] = [];

		const prototype = GlCliGitProvider.prototype as unknown as {
			addDiscoveredRepository: unknown;
			scmRepositorySearch: ScmSearch;
		};
		const fakeThis = {
			addDiscoveredRepository: prototype.addDiscoveredRepository,
			addRepository: (_folder: unknown, uri: Uri) => {
				added.push(uri);
				return [{ id: uri.toString(), uri: uri }];
			},
			cache: { trackedPaths: { clear: () => {} } },
			container: { git: { getRepository: () => undefined } },
			ensureGit: () => Promise.resolve(),
			getScmGitApi: () =>
				Promise.resolve({
					state: 'initialized',
					repositories: [{ rootUri: stalled }, { rootUri: healthy }],
				}),
			provider: {
				config: {
					getGitDir: (path: string) =>
						path === stalled.fsPath
							? Promise.reject(new CancellationError(undefined, 'timeout'))
							: Promise.resolve(gitDir),
				},
			},
			whenScmRepositoriesInitialized: () => Promise.resolve(),
		};

		const repositories = await prototype.scmRepositorySearch.call(fakeThis, folder);

		assert.strictEqual(repositories.length, 1);
		assert.deepStrictEqual(
			added.map(u => u.fsPath),
			[healthy.fsPath],
		);
	});

	test('a folder whose repository lookup gets no answer is skipped, without failing the rest of the search', async () => {
		const folder = Uri.file('/workspace');
		const stalled = Uri.file('/workspace/stalled');
		const healthy = Uri.file('/workspace/healthy');
		const added: string[] = [];

		const prototype = GlCliGitProvider.prototype as unknown as {
			findDiscoverableRepositoryUri: unknown;
			repositorySearch: (folderOrUri: Uri, depth?: number) => Promise<unknown[]>;
		};
		const fakeThis = {
			addDiscoveredRepository: (uri: Uri) => {
				added.push(uri.fsPath);
				return [{ id: uri.toString() }];
			},
			findDiscoverableRepositoryUri: prototype.findDiscoverableRepositoryUri,
			findRepositoryUri: (uri: Uri) => {
				if (uri.fsPath === healthy.fsPath) return Promise.resolve(healthy);

				return Promise.reject(new CancellationError(undefined, 'timeout'));
			},
			repositorySearchCore: () => Promise.resolve([`${stalled.fsPath}/.git`, `${healthy.fsPath}/.git`]),
			toCanonicalMap: new Map(),
		};

		const repositories = await prototype.repositorySearch.call(fakeThis, folder, 1);

		assert.strictEqual(repositories.length, 1);
		assert.deepStrictEqual(added, [healthy.fsPath]);
	});

	suite('findRepositoryUri', () => {
		const findRepositoryUri = GlCliGitProvider.prototype.findRepositoryUri;

		function fakeThisReading(getRepositoryInfo: () => Promise<unknown>): unknown {
			return {
				fromCanonicalMap: new Map<string, Uri>(),
				provider: { config: { getRepositoryInfo: getRepositoryInfo } },
				toCanonicalMap: new Map<string, Uri>(),
				unsafePaths: new Set<string>(),
			};
		}

		function holdRead<T>(): { started: Promise<void>; start: () => Promise<T>; settle: (value: T) => void } {
			let markStarted!: () => void;
			const started = new Promise<void>(resolve => {
				markStarted = resolve;
			});
			let settle!: (value: T) => void;
			const result = new Promise<T>(resolve => {
				settle = resolve;
			});
			return {
				started: started,
				start: () => {
					markStarted();
					return result;
				},
				settle: settle,
			};
		}

		const root = '/gitlens-test-does-not-exist/repo';
		function repositoryInfo(gitDir: string): unknown {
			return { repoPath: root, gitDir: gitDir, commonGitDir: undefined, superprojectPath: undefined };
		}

		test('a call made while a lookup is in flight reads again rather than joining it', async () => {
			const read = holdRead<unknown>();
			let calls = 0;
			const fakeThis = fakeThisReading(() => {
				calls++;
				return calls === 1 ? read.start() : Promise.resolve(repositoryInfo(`${root}/.git-new`));
			});

			const first = findRepositoryUri.call(fakeThis, Uri.file(`${root}/src`), true);
			await read.started;
			const second = findRepositoryUri.call(fakeThis, Uri.file(`${root}/src`), true);
			read.settle(repositoryInfo(`${root}/.git-old`));
			await Promise.all([first, second]);

			assert.strictEqual(calls, 2);
		});

		test('rejects, rather than answering no repository, when git gives no answer', async () => {
			const uri = Uri.file('/gitlens-test-does-not-exist');
			for (const noAnswer of [
				new CancellationError(undefined, 'timeout'),
				new GitError(new Error('terminated')),
				new UnableToFindGitError(),
				new InvalidGitConfigError(new Error('bad config')),
			]) {
				await assert.rejects(
					findRepositoryUri.call(
						fakeThisReading(() => Promise.reject(noAnswer)),
						uri,
						true,
					),
					(ex: unknown) => ex === noAnswer,
				);
			}
		});

		test('answers no repository for any other failure', async () => {
			const fakeThis = fakeThisReading(() => Promise.reject(new Error('unrelated')));
			assert.strictEqual(
				await findRepositoryUri.call(fakeThis, Uri.file('/gitlens-test-does-not-exist'), true),
				undefined,
			);
		});
	});
});
