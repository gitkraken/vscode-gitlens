// KEEP: plain CommonJS with no imports but `vscode` — @vscode/test-web loads it in the webworker extension host unbundled
// oxlint-disable-next-line typescript/no-require-imports
const vscode = require('vscode');

const extensionId = 'eamodio.gitlens';
// KEEP: main registers 844–850 gitlens.* commands on the web (21.12.2026); lower it only when commands are removed
const minRegisteredCommands = 820;
const requiredCommands = [
	'gitlens.toggleFileBlame',
	'gitlens.toggleLineBlame',
	'gitlens.toggleCodeLens',
	'gitlens.diffWithPrevious',
	'gitlens.compareWith',
	'gitlens.openFileOnRemote',
	'gitlens.copyRemoteFileUrlToClipboard',
	'gitlens.copyShaToClipboard',
	'gitlens.gitCommands',
	'gitlens.showCommitSearch',
	'gitlens.showQuickCommitFileDetails',
	'gitlens.showLaunchpad',
	'gitlens.showGraph',
	'gitlens.showCommitsView',
	'gitlens.showPatchDetailsPage',
	'gitlens.showRepositoriesView',
	'gitlens.showBranchesView',
	'gitlens.showFileHistoryView',
	'gitlens.showLineHistoryView',
	'gitlens.showSearchAndCompareView',
	'gitlens.showStashesView',
	'gitlens.showWorktreesView',
	'gitlens.ai.generateCommitMessage',
];
// KEEP: GitLens commands resolve before their async handler finishes, so the opened webview tab is the evidence
const webviewCommands = [
	{ command: 'gitlens.showSettingsPage', viewType: 'gitlens.settings', fileName: 'settings' },
	{ command: 'gitlens.showWelcomePage', viewType: 'gitlens.welcome', fileName: 'welcome' },
];

function log(message) {
	console.log(`[web-smoke] ${message}`);
}

async function waitFor(check, timeoutMs) {
	const deadline = Date.now() + Number(timeoutMs);
	for (;;) {
		if (await check()) return true;
		if (Date.now() >= deadline) return false;

		await new Promise(resolve => setTimeout(resolve, 250));
	}
}

async function withTimeout(promise, ms, label) {
	let timer;
	try {
		await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function getRegisteredCommands() {
	return (await vscode.commands.getCommands(true)).filter(c => c.startsWith('gitlens.'));
}

function findWebviewTab(viewType) {
	return vscode.window.tabGroups.all
		.flatMap(g => g.tabs)
		.find(t => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(viewType));
}

async function readWebviewFile(ext, name) {
	try {
		const bytes = await vscode.workspace.fs.readFile(
			vscode.Uri.joinPath(ext.extensionUri, 'dist', 'webviews', name),
		);
		return bytes.byteLength;
	} catch {
		return 0;
	}
}

async function run() {
	const failures = [];
	const ext = vscode.extensions.getExtension(extensionId);
	if (ext == null) throw new Error(`${extensionId} is not installed in the web extension host`);

	const started = Date.now();
	try {
		await withTimeout(Promise.resolve(ext.activate()), 60_000, 'activate');
		log(`activate: ok in ${Date.now() - started}ms, isActive=${ext.isActive}`);
	} catch (ex) {
		throw new Error(`activate failed: ${ex?.stack ?? ex}`, { cause: ex });
	}

	let registered = [];
	await waitFor(async () => {
		registered = await getRegisteredCommands();
		return registered.length >= minRegisteredCommands;
	}, 10_000);
	log(`commands: registered gitlens.*=${registered.length}`);
	if (registered.length < minRegisteredCommands) {
		failures.push(`only ${registered.length} gitlens.* commands registered (expected >= ${minRegisteredCommands})`);
	}

	const missing = requiredCommands.filter(c => !registered.includes(c));
	if (missing.length) {
		failures.push(`required commands not registered: ${missing.join(', ')}`);
	}

	const focusGroupCommands = ['workbench.action.focusFirstEditorGroup', 'workbench.action.focusSecondEditorGroup'];
	for (const [i, { command, viewType, fileName }] of webviewCommands.entries()) {
		for (const name of [`${fileName}.html`, `${fileName}.js`]) {
			if (!(await readWebviewFile(ext, name))) {
				failures.push(`${command}: dist/webviews/${name} is missing or empty`);
			}
		}

		if (!registered.includes(command)) {
			failures.push(`${command}: not registered`);
			continue;
		}

		// KEEP: each webview opens in its own editor group, so all stay visible (and rendered) for run.mjs to check
		await vscode.commands.executeCommand(focusGroupCommands[i]);
		const t = Date.now();
		try {
			await withTimeout(Promise.resolve(vscode.commands.executeCommand(command)), 30_000, command);
		} catch (ex) {
			failures.push(`${command}: threw ${ex?.message ?? ex}`);
			continue;
		}

		let tab;
		await waitFor(() => (tab = findWebviewTab(viewType)) != null, 15_000);
		if (tab == null) {
			failures.push(`${command}: no ${viewType} webview tab within 15s`);
			continue;
		}

		log(`${command}: tab "${tab.label}" open after ${Date.now() - t}ms`);
	}

	const [first, last] = webviewCommands.map(w => findWebviewTab(w.viewType));
	if (first != null && last != null && first.group.viewColumn === last.group.viewColumn) {
		log(`${last.label} opened in the same editor group as ${first.label}; moving it to the next group`);
		await vscode.commands.executeCommand('workbench.action.moveEditorToNextGroup');
		const separated = await waitFor(() => {
			const [a, b] = webviewCommands.map(w => findWebviewTab(w.viewType));
			return a != null && b != null && a.group.viewColumn !== b.group.viewColumn;
		}, 5_000);
		if (!separated) {
			failures.push('could not show the webviews in separate editor groups');
		}
	}

	if (failures.length) throw new Error(`web smoke failed:\n  ${failures.join('\n  ')}`);

	log('extension host checks passed');
}

module.exports = { run: run };
