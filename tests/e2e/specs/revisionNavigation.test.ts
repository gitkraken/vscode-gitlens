import * as process from 'node:process';
import type { VSCodeInstance } from '../baseTest.js';
import { test as base, createTmpDir, expect, GitFixture } from '../baseTest.js';
import { MaxTimeout } from '../timeouts.js';

const oldFile = 'before.txt';
const newFile = 'after.txt';
const missingSha = '0000000000000000000000000000000000000000-';

function lines(...changed: number[]): string {
	return `${Array.from({ length: 10 }, (_, i) => `line ${i + 1}${changed.includes(i + 1) ? ' changed' : ''}`).join('\n')}\n`;
}

const contents = {
	first: lines(),
	second: lines(2),
	renamed: lines(2, 4),
	fourth: lines(2, 4, 6),
	latest: lines(2, 4, 6, 8),
	working: lines(2, 4, 6, 8, 10),
};

let shas: { first: string; second: string; renamed: string; fourth: string; latest: string };

const test = base.extend({
	vscodeOptions: [
		{
			vscodeVersion: process.env.VSCODE_VERSION ?? 'stable',
			setup: async () => {
				const repoDir = await createTmpDir();
				const git = new GitFixture(repoDir);
				await git.init();

				const commit = async (message: string, file: string, content: string): Promise<string> => {
					await git.commit(message, file, content);
					return git.getSha();
				};

				const first = await commit('Add file', oldFile, contents.first);
				const second = await commit('Change line 2', oldFile, contents.second);
				await commit('Add unrelated file', 'unrelated.txt', 'one');
				await git.move(oldFile, newFile);
				const renamed = await commit('Rename file and change line 4', newFile, contents.renamed);
				await commit('Change unrelated file', 'unrelated.txt', 'two');
				const fourth = await commit('Change line 6', newFile, contents.fourth);
				const latest = await commit('Change line 8', newFile, contents.latest);
				await commit('Change unrelated file again', 'unrelated.txt', 'three');
				await git.createFile(newFile, contents.working);

				shas = { first: first, second: second, renamed: renamed, fourth: fourth, latest: latest };
				return repoDir;
			},
		},
		{ scope: 'worker' },
	],
});

async function getOpenDiff(vscode: VSCodeInstance) {
	const { kind, original, file } = await vscode.gitlens.getActiveEditorState();
	const refs = await vscode.gitlens.getActiveGitLensDiffRefs();
	return {
		kind: kind,
		left: { file: original, sha: refs?.original },
		right: {
			file: file,
			sha: refs?.modified ?? 'working file',
			text: await vscode.gitlens.getActiveEditorText(),
		},
		// KEEP: read last, or the previous diff's value could be paired with the new diff's refs
		loaded: await vscode.gitlens.isActiveDiffLoaded(),
	};
}

test.describe('Revision navigation', () => {
	test.describe.configure({ mode: 'default' });

	test.afterEach(async ({ vscode }) => {
		await vscode.gitlens.resetUI();
	});

	test('Previous and Next Revision step through every change to a file with uncommitted edits, across a rename', async ({
		vscode,
	}) => {
		const workingChanges = {
			kind: 'diff',
			left: { file: newFile, sha: shas.latest },
			right: { file: newFile, sha: 'working file', text: contents.working },
		};
		const latestChange = {
			kind: 'diff',
			left: { file: newFile, sha: shas.fourth },
			right: { file: newFile, sha: shas.latest, text: contents.latest },
		};
		const fourthChange = {
			kind: 'diff',
			left: { file: newFile, sha: shas.renamed },
			right: { file: newFile, sha: shas.fourth, text: contents.fourth },
		};
		const renameChange = {
			kind: 'diff',
			left: { file: oldFile, sha: shas.second },
			right: { file: newFile, sha: shas.renamed, text: contents.renamed },
		};
		const secondChange = {
			kind: 'diff',
			left: { file: oldFile, sha: shas.first },
			right: { file: oldFile, sha: shas.second, text: contents.second },
		};
		const firstChange = {
			kind: 'diff',
			left: { file: oldFile, sha: missingSha },
			right: { file: oldFile, sha: shas.first, text: contents.first },
		};

		await vscode.gitlens.showFileAtLine(newFile, 0);

		// SEE: VS Code shows at most 9 editor title items and moves the rest, these buttons included, into "More Actions"
		// (VS Code 1.151.1, `overflowBehavior: { maxItems: 9 }` in workbench.desktop.main.js)
		for (const [step, expected] of [
			workingChanges,
			latestChange,
			fourthChange,
			renameChange,
			secondChange,
			firstChange,
		].entries()) {
			await vscode.gitlens.executeCommand('gitlens.diffWithPrevious');
			await expect
				.poll(() => getOpenDiff(vscode), {
					timeout: MaxTimeout,
					message: `Previous Revision, step ${step + 1}`,
				})
				.toEqual({ ...expected, loaded: true });
		}

		for (const [step, expected] of [
			secondChange,
			renameChange,
			fourthChange,
			latestChange,
			workingChanges,
		].entries()) {
			await vscode.gitlens.executeCommand('gitlens.diffWithNext');
			await expect
				.poll(() => getOpenDiff(vscode), { timeout: MaxTimeout, message: `Next Revision, step ${step + 1}` })
				.toEqual({ ...expected, loaded: true });
		}
	});
});
