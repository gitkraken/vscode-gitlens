import * as assert from 'node:assert';
// KEEP: the container must initialize before the command decorators' circular imports
import '../../container.js';
import * as sinon from 'sinon';
import type { TextEditor } from 'vscode';
import { Selection, Uri } from 'vscode';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import type { Container } from '../../container.js';
import { GitUri } from '../../git/gitUri.js';
import type { CommandContext } from '../commandContext.js';
import type { CopyFileDeepLinkCommandArgs } from '../copyDeepLink.js';
import { CopyFileDeepLinkCommand } from '../copyDeepLink.js';

suite('CopyFileDeepLinkCommand', () => {
	const repoPath = '/test/repo';
	const fileUri = Uri.file(`${repoPath}/file.txt`);
	const remoteUrl = 'https://github.com/test/repo.git';
	let copyFileDeepLinkUrl: sinon.SinonStub;
	let command: CopyFileDeepLinkCommand;
	let sandbox: sinon.SinonSandbox;
	let getRelativePath: sinon.SinonStub;

	setup(() => {
		sandbox = sinon.createSandbox();
		getRelativePath = sandbox.stub().returns('file.txt');
		copyFileDeepLinkUrl = sinon.stub().resolves();
		const container = {
			git: {
				getRelativePath: getRelativePath,
				getRepositoryService: () => ({
					remotes: {
						getRemotes: () => Promise.resolve([{ name: 'origin', default: true, url: remoteUrl }]),
					},
				}),
			},
			deepLinks: { copyFileDeepLinkUrl: copyFileDeepLinkUrl },
		} as unknown as Container;
		// KEEP: constructing the command would register a second instance of the running extension's command
		command = Object.create(CopyFileDeepLinkCommand.prototype) as CopyFileDeepLinkCommand;
		(command as unknown as { container: Container }).container = container;
	});

	teardown(() => {
		sandbox.restore();
	});

	async function getLinesForContext(context: Partial<CommandContext>): Promise<number[] | undefined> {
		const args: CopyFileDeepLinkCommandArgs = {
			repoPath: repoPath,
			filePath: 'file.txt',
			ref: createReference('a'.repeat(40), repoPath, { refType: 'revision' }),
		};

		await (
			command as unknown as {
				preExecute(context: CommandContext, args?: CopyFileDeepLinkCommandArgs): Promise<void>;
			}
		).preExecute(
			{
				command: 'gitlens.copyDeepLinkToLines',
				type: 'uri',
				uri: fileUri,
				args: [],
				...context,
			} as CommandContext,
			args,
		);

		assert.strictEqual(copyFileDeepLinkUrl.callCount, 1);
		const [linkRepoPath, linkFilePath, linkRemoteUrl, lines] = copyFileDeepLinkUrl.firstCall.args as [
			string,
			string,
			string,
			number[] | undefined,
		];
		assert.strictEqual(linkRepoPath, repoPath);
		assert.strictEqual(linkFilePath, 'file.txt');
		assert.strictEqual(linkRemoteUrl, remoteUrl);

		return lines;
	}

	function getLines(
		anchorLine: number,
		anchorCharacter: number,
		activeLine: number,
		activeCharacter: number,
	): Promise<number[] | undefined> {
		return getLinesForContext({
			editor: {
				document: { uri: fileUri },
				selection: new Selection(anchorLine, anchorCharacter, activeLine, activeCharacter),
			} as unknown as TextEditor,
		});
	}

	test('a selection that ends at the start of a line excludes that line', async () => {
		assert.deepStrictEqual(await getLines(1, 0, 4, 0), [2, 4]);
	});

	test('a reversed selection that starts at the start of a line links to the same lines', async () => {
		assert.deepStrictEqual(await getLines(4, 0, 1, 0), [2, 4]);
	});

	test('a selection that starts inside a line and ends at the start of a line excludes the last line', async () => {
		assert.deepStrictEqual(await getLines(1, 3, 4, 0), [2, 4]);
	});

	test('a selection of a single whole line links to that line', async () => {
		assert.deepStrictEqual(await getLines(2, 0, 3, 0), [3]);
	});

	test('a selection from inside a line to the start of the next line links to that line', async () => {
		assert.deepStrictEqual(await getLines(2, 4, 3, 0), [3]);
	});

	test('a selection that ends inside a line links to every line it touches', async () => {
		assert.deepStrictEqual(await getLines(1, 2, 3, 5), [2, 4]);
	});

	test('a selection that ends after the first character of a line includes that line', async () => {
		assert.deepStrictEqual(await getLines(1, 0, 4, 1), [2, 5]);
	});

	test('a selection within a line links to that line', async () => {
		assert.deepStrictEqual(await getLines(2, 1, 2, 6), [3]);
	});

	test('a selection on the first line links to the first line', async () => {
		assert.deepStrictEqual(await getLines(0, 0, 1, 0), [1]);
	});

	test('a cursor with nothing selected links to no lines', async () => {
		assert.strictEqual(await getLines(2, 0, 2, 0), undefined);
	});

	test('a line from the gutter links to that line', async () => {
		assert.deepStrictEqual(await getLinesForContext({ type: 'editorLine', line: 6 }), [7]);
	});

	suite('path derived from the editor uri', () => {
		function executeForUri(gitUri: Partial<GitUri>): Promise<void> {
			sandbox.stub(GitUri, 'fromUri').resolves({ sha: undefined, ...gitUri } as unknown as GitUri);
			return command.execute(undefined, fileUri);
		}

		test('uses the provider-aware relative path for a virtual workspace repo', async () => {
			const vfsRepoPath = 'vscode-vfs://github/owner/repo';
			getRelativePath.returns('dir/Binary Files.txt');

			await executeForUri({
				repoPath: vfsRepoPath,
				path: '/owner/repo/dir/Binary Files.txt',
				fsPath: '/owner/repo/dir/Binary Files.txt',
			});

			assert.strictEqual(getRelativePath.callCount, 1);
			assert.strictEqual(getRelativePath.firstCall.args[1], vfsRepoPath);
			assert.strictEqual(copyFileDeepLinkUrl.callCount, 1);
			assert.strictEqual(copyFileDeepLinkUrl.firstCall.args[0], vfsRepoPath);
			assert.strictEqual(copyFileDeepLinkUrl.firstCall.args[1], 'dir/Binary Files.txt');
		});

		test('copies nothing when the file is outside the repo', async () => {
			getRelativePath.returns('../other/file.txt');

			await executeForUri({ repoPath: repoPath, path: '/test/other/file.txt', fsPath: '/test/other/file.txt' });

			assert.strictEqual(copyFileDeepLinkUrl.callCount, 0);
		});

		test('keeps a relative filePath passed in the args without recomputing it', async () => {
			sandbox
				.stub(GitUri, 'fromUri')
				.resolves({ repoPath: repoPath, path: fileUri.path, sha: undefined } as unknown as GitUri);

			await command.execute(undefined, fileUri, { repoPath: repoPath, filePath: 'src/a.ts' });

			assert.strictEqual(getRelativePath.callCount, 0);
			assert.strictEqual(copyFileDeepLinkUrl.firstCall.args[1], 'src/a.ts');
		});
	});
});
