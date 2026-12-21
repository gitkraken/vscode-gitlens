import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { open } from '@vscode/test-web';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values } = parseArgs({
	options: {
		commit: { type: 'string' },
		out: { type: 'string', default: join(root, 'out', 'web-smoke') },
		port: { type: 'string' },
	},
});

const outRoot = join(root, 'out');
const outDir = resolve(values.out);
const outRelative = relative(outRoot, outDir);
if (outRelative === '' || outRelative.startsWith('..') || isAbsolute(outRelative)) {
	console.error(`--out must be a folder inside ${outRoot}`);
	process.exit(2);
}
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

let port = Number(values.port ?? 0);
if (!port) {
	const probe = createServer();
	await new Promise((resolveListen, rejectListen) => {
		probe.once('error', rejectListen);
		probe.listen(0, 'localhost', () => {
			resolveListen(undefined);
		});
	});
	const address = probe.address();
	port = typeof address === 'object' && address != null ? address.port : 0;
	await new Promise(resolveClose => {
		probe.close(() => {
			resolveClose(undefined);
		});
	});
}
const lines = [];
const smokeLines = [];
const hostErrors = new Set();

function record(source, text) {
	lines.push(`[${new Date().toISOString()}] [${source}] ${text}`);
	if (source === 'host:error') {
		const message = text
			.split('\n')
			.filter(l => !/^\s+at /.test(l))
			.join('\n')
			.slice(0, 2000);
		if (message.includes('web smoke failed') || message.includes('activate failed')) {
			smokeLines.push(message);
		} else if (hostErrors.size < 20) {
			hostErrors.add(message);
		}

		return;
	}

	if (
		!source.startsWith('browser') &&
		(text.includes('[web-smoke]') || text.includes('web smoke failed') || text.includes('activate failed'))
	) {
		smokeLines.push(text);
	}
}

// KEEP: render is checked from the page, since the extension host can't see into a webview
const webviews = [
	{ name: 'settings', selector: 'gl-settings-app' },
	{ name: 'welcome', selector: 'gl-welcome-app' },
];

// KEEP: a frame that stops answering must not use up the whole render budget, so each probe gets its own cap
const probeTimeoutMs = 2_000;
const screenshotTimeoutMs = 10_000;

function isRendered(selector) {
	const el = document.querySelector(selector);
	return el != null && customElements.get(selector) != null && (el.shadowRoot?.childElementCount ?? 0) > 0;
}

async function probeFrame(frame, selector, deadline) {
	let timer;
	try {
		const rendered = await Promise.race([
			frame.evaluate(isRendered, selector),
			new Promise((_, reject) => {
				timer = setTimeout(
					reject,
					Math.min(probeTimeoutMs, Math.max(0, deadline - Date.now())),
					new Error('render probe timed out'),
				);
			}),
		]);
		return rendered === true;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

async function checkWebviews(page, deadline) {
	const results = [];
	for (const { name, selector } of webviews) {
		let rendered = false;
		for (const frame of page.frames()) {
			if (Date.now() >= deadline) break;

			rendered = await probeFrame(frame, selector, deadline);
			if (rendered) break;
		}
		results.push({ name: name, selector: selector, rendered: rendered });
	}
	return results;
}

let server;
let browser;
let page;
let code = 1;
let webviewResults = [];
let timeout;
let shuttingDown = false;

function writeOutputs() {
	writeFileSync(join(outDir, 'console.log'), `${lines.join('\n')}\n`);
	const errorLines = hostErrors.size
		? ['', 'First distinct errors logged by the workbench and extension host:', ...hostErrors]
		: [];
	writeFileSync(join(outDir, 'summary.txt'), `${[...smokeLines, `exit=${code}`, ...errorLines].join('\n')}\n`);
	writeFileSync(
		join(outDir, 'summary.json'),
		JSON.stringify({ exitCode: code, webviews: webviewResults }, undefined, '\t'),
	);
}

async function takeScreenshot(target) {
	let timer;
	try {
		await Promise.race([
			target.screenshot({ path: join(outDir, 'failure.png'), fullPage: true, timeout: screenshotTimeoutMs }),
			new Promise((_, reject) => {
				timer = setTimeout(reject, screenshotTimeoutMs, new Error(`timed out after ${screenshotTimeoutMs}ms`));
			}),
		]);
	} catch (ex) {
		record('runner', `[web-smoke] screenshot failed: ${String(ex?.message ?? ex)}`);
		writeOutputs();
	} finally {
		clearTimeout(timer);
	}
}

try {
	server = await open({
		browserType: 'none',
		extensionDevelopmentPath: root,
		extensionTestsPath: join(root, 'tests', 'web', 'smoke.web.cjs'),
		folderPath: join(root, 'tests', 'web', 'fixture'),
		quality: 'stable',
		commit: values.commit,
		testRunnerDataDir: join(root, '.vscode-test-web'),
		port: port,
	});

	browser = await chromium.launch({ headless: true, args: process.platform === 'linux' ? ['--no-sandbox'] : [] });
	page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

	let finish;
	const finished = new Promise(r => {
		finish = r;
	});
	await page.exposeFunction('codeAutomationLog', (type, args) => {
		const text = args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
		record(`host:${type}`, text);
		console.log(text);
	});
	await page.exposeFunction('codeAutomationExit', c => {
		finish(c);
	});
	page.on('console', m => record(`browser:${m.type()}`, m.text()));
	page.on('pageerror', ex => record('browser:pageerror', String(ex?.stack ?? ex)));
	page.on('crash', () => {
		if (shuttingDown) return;

		record('runner', '[web-smoke] the page crashed');
		finish('crash');
	});
	page.on('close', () => {
		if (shuttingDown) return;

		record('runner', '[web-smoke] the page closed before the checks finished');
		finish('close');
	});
	browser.on('disconnected', () => {
		if (shuttingDown) return;

		record('runner', '[web-smoke] the browser disconnected before the checks finished');
		finish('disconnected');
	});
	timeout = setTimeout(() => {
		finish('timeout');
	}, 5 * 60_000);

	await page.goto(`http://localhost:${port}`);
	const exit = await finished;
	code = exit === 0 ? 0 : 1;
	if (exit === 'timeout') {
		record('runner', '[web-smoke] the extension host checks did not finish within 5 minutes');
	}
	if (typeof exit === 'string') {
		throw new Error(`the smoke test ended early (${exit})`);
	}

	const deadline = Date.now() + 15_000;
	for (;;) {
		webviewResults = await checkWebviews(page, deadline);
		if (webviewResults.every(r => r.rendered) || Date.now() >= deadline) break;

		await page.waitForTimeout(500);
	}

	for (const r of webviewResults) {
		const text = `[web-smoke] ${r.name} webview ${r.rendered ? 'rendered' : `NOT rendered (no populated <${r.selector}> in any frame)`}`;
		record('runner', text);
		console.log(text);
		if (!r.rendered) {
			code = 1;
		}
	}
} catch (ex) {
	record('runner', `[web-smoke] runner failed: ${String(ex?.stack ?? ex)}`);
	console.error(ex);
	code = 1;
} finally {
	clearTimeout(timeout);
	writeOutputs();
	if (code !== 0 && page != null) {
		await takeScreenshot(page);
	}
	shuttingDown = true;
	await browser?.close().catch(() => undefined);
	server?.dispose();
}

console.log(`[web-smoke] ${code === 0 ? 'PASS' : 'FAIL'} — logs in ${outDir}`);
process.exit(code);
