#!/usr/bin/env node
/**
 * MCP server for agentic VS Code extension inspection.
 *
 * Provides a persistent Playwright/Electron session that agents can interact
 * with via MCP tools: launch VS Code, take screenshots, click elements,
 * inspect DOM, execute commands, and rebuild/reload — all on a single
 * long-lived VS Code instance.
 *
 * Designed to work with any VS Code extension. GitLens-specific defaults
 * are loaded from .vscode-agent.json if present.
 *
 * Usage (via .mcp.json):
 *   { "mcpServers": { "vscode-inspector": { "command": "node", "args": ["scripts/mcp-vscode-server.mjs"] } } }
 */
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptRoot = path.resolve(__dirname, '..');

// =============================================================================
// Session state
// =============================================================================
let state = 'idle'; // idle | launching | ready
let electronApp = null;
let page = null;
let evaluateFn = null;
let tempDir = null;
// Set only for named (persisted) sessions — see `launch`'s `session` arg. Unlike `tempDir` this is
// NEVER deleted by cleanup(); it holds the signed-in account that makes the session worth persisting.
let sessionDir = null;
let userDataDir = null;
let launchTime = null;
let sessionConfig = {};
// Last simulated plan applied via `set_account`, re-applied after an extension-host restart (the
// simulator only ever calls changeSubscription with `{ store: false }`, so a restart drops it).
let lastAccount = null;
let xvfbProcess = null;
let consoleBuffer = [];
let originalWindowSize = null;
const MAX_CONSOLE_ENTRIES = 500;
// Default tail applied to read_logs / read_console when no explicit last_n is given, so an
// unfiltered read can't dump tens of KB (~10K tokens) in a single call.
const DEFAULT_READ_LIMIT = 200;

// =============================================================================
// Load optional .vscode-agent.json config
// =============================================================================
function loadAgentConfig(extensionPath) {
	const configPath = path.join(extensionPath, '.vscode-agent.json');
	if (existsSync(configPath)) {
		try {
			return JSON.parse(readFileSync(configPath, 'utf8'));
		} catch {
			return {};
		}
	}
	return {};
}

// =============================================================================
// VS Code auto-detection (from e2e-dev-inspect.mjs)
// =============================================================================
const vscodePaths = {
	stable: [
		'/Applications/Visual Studio Code.app/Contents/MacOS/Code',
		`${os.homedir()}/Applications/Visual Studio Code.app/Contents/MacOS/Code`,
		'/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
		`${os.homedir()}/Applications/Visual Studio Code.app/Contents/MacOS/Electron`,
		'/usr/share/code/code',
		`${os.homedir()}/.local/share/code/code`,
		'/snap/code/current/usr/share/code/code',
	],
	insiders: [
		'/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Code - Insiders',
		`${os.homedir()}/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Code - Insiders`,
		'/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Electron',
		`${os.homedir()}/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Electron`,
		'/usr/share/code-insiders/code-insiders',
		`${os.homedir()}/.local/share/code-insiders/code-insiders`,
		'/snap/code-insiders/current/usr/share/code-insiders/code-insiders',
	],
};

function getWindowsPaths(flavor) {
	const paths = [];
	if (flavor === 'stable' || flavor === undefined) {
		if (process.env.LOCALAPPDATA) paths.push(`${process.env.LOCALAPPDATA}/Programs/Microsoft VS Code/Code.exe`);
		if (process.env.ProgramFiles) paths.push(`${process.env.ProgramFiles}/Microsoft VS Code/Code.exe`);
	}
	if (flavor === 'insiders' || flavor === undefined) {
		if (process.env.LOCALAPPDATA)
			paths.push(`${process.env.LOCALAPPDATA}/Programs/Microsoft VS Code Insiders/Code - Insiders.exe`);
		if (process.env.ProgramFiles)
			paths.push(`${process.env.ProgramFiles}/Microsoft VS Code Insiders/Code - Insiders.exe`);
	}
	return paths;
}

function findVSCode(explicit, flavor = 'stable') {
	if (explicit) return explicit;
	const other = flavor === 'insiders' ? 'stable' : 'insiders';
	const candidates = [
		...vscodePaths[flavor],
		...getWindowsPaths(flavor),
		...vscodePaths[other],
		...getWindowsPaths(other),
	];
	for (const c of candidates) {
		if (existsSync(c)) return c;
	}
	throw new Error('Could not find VS Code. Pass vscode_path, install VS Code, or set download_vscode: true.');
}

// =============================================================================
// Display handling for headless Linux (WSL/SSH)
// =============================================================================
const XVFB_DISPLAY = ':99';

function ensureDisplay(screenResolution = '1920x1080x24') {
	if (process.platform !== 'linux') {
		return process.env.DISPLAY;
	}
	// A set DISPLAY (e.g. an SSH-forwarded ":10.0") can be dead — trusting it blindly makes
	// electron.launch fail with "Missing X server" and triggers relaunch storms. Validate it
	// with xdpyinfo and fall through to Xvfb when unreachable. If xdpyinfo isn't installed we
	// can't validate, so trust the set display (preserves prior behavior).
	if (process.env.DISPLAY) {
		try {
			execFileSync('which', ['xdpyinfo'], { stdio: 'ignore' });
		} catch {
			return process.env.DISPLAY;
		}
		try {
			execFileSync('xdpyinfo', ['-display', process.env.DISPLAY], { stdio: 'ignore' });
			return process.env.DISPLAY;
		} catch {
			// Dead display — fall through to the Xvfb fallback below.
		}
	}
	try {
		execFileSync('which', ['Xvfb'], { stdio: 'ignore' });
		try {
			execFileSync('xdpyinfo', ['-display', XVFB_DISPLAY], { stdio: 'ignore' });
			return XVFB_DISPLAY;
		} catch {
			// Not running, start it
		}
		xvfbProcess = spawn('Xvfb', [XVFB_DISPLAY, '-screen', '0', screenResolution], {
			detached: true,
			stdio: 'ignore',
		});
		xvfbProcess.unref();
		execFileSync('sleep', ['0.5']);
		return XVFB_DISPLAY;
	} catch {
		return undefined;
	}
}

function getFrontmostAppPid() {
	if (process.platform !== 'darwin') return undefined;

	try {
		const out = execFileSync('lsappinfo', ['list'], { encoding: 'utf8' });
		const marker = out.indexOf('(in front)');
		if (marker === -1) return undefined;

		const start = out.lastIndexOf('\n\n', marker);
		const end = out.indexOf('\n\n', marker);
		const block = out.slice(start === -1 ? 0 : start, end === -1 ? undefined : end);
		const match = /pid = (\d+)/.exec(block);
		return match ? Number(match[1]) : undefined;
	} catch {
		return undefined;
	}
}

function activateAppByPid(pid) {
	if (process.platform !== 'darwin') return;

	try {
		execFileSync(
			'osascript',
			[
				'-l',
				'JavaScript',
				'-e',
				`ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}); a.isNil() ? "gone" : String(a.activateWithOptions($.NSApplicationActivateIgnoringOtherApps))`,
			],
			{ stdio: 'pipe' },
		);
	} catch {}
}

// Descendant PIDs of an Electron main process — used to find crashpad/gsettings/helper
// processes that detach from Electron and outlive electronApp.close().
function listDescendants(rootPid) {
	try {
		const out = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' });
		const childrenByPpid = new Map();
		for (const line of out.split('\n')) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const [pid, ppid] = trimmed.split(/\s+/).map(Number);
			if (!childrenByPpid.has(ppid)) childrenByPpid.set(ppid, []);
			childrenByPpid.get(ppid).push(pid);
		}
		const result = [];
		const queue = [...(childrenByPpid.get(rootPid) ?? [])];
		while (queue.length) {
			const pid = queue.shift();
			result.push(pid);
			for (const child of childrenByPpid.get(pid) ?? []) queue.push(child);
		}
		return result;
	} catch {
		return [];
	}
}

// Reads /proc/<pid>/<name> (e.g. "cmdline", "environ") as text, NUL-delimited fields
// replaced with spaces so cmdline/environ read like a normal string.
function readProcFile(pid, name) {
	try {
		return readFileSync(`/proc/${pid}/${name}`, 'utf8').replace(/\0/g, ' ');
	} catch {
		return null;
	}
}

function readProcessArgs(pid) {
	const cmdline = readProcFile(pid, 'cmdline');
	if (cmdline != null) return cmdline;

	try {
		return execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).trim() || null;
	} catch {
		return null;
	}
}

function listProcessArgs() {
	const argsByPid = new Map();
	let out;
	try {
		out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
	} catch {
		return argsByPid;
	}
	for (const line of out.split('\n')) {
		const m = line.trim().match(/^(\d+)\s+(.*)$/);
		if (m == null || Number(m[1]) === process.pid) continue;

		argsByPid.set(Number(m[1]), m[2]);
	}
	return argsByPid;
}

function listProcessesUsing(dir) {
	const pids = [];
	for (const [pid, args] of listProcessArgs()) {
		if (args.includes(dir)) {
			pids.push(pid);
		}
	}
	return pids;
}

function hasUserDataDirArg(args, dir) {
	const flag = `--user-data-dir=${dir}`;
	const at = args.indexOf(flag);
	return at !== -1 && (at + flag.length === args.length || /\s/.test(args[at + flag.length]));
}

// KEEP: match the flag, not the bare dir — orphaned helpers (globalStorage/eamodio.gitlens/gk) carry the dir too
function listVSCodeUsingUserDataDir(dir, argsByPid = listProcessArgs(), exclude = new Set()) {
	const pids = [];
	for (const [pid, args] of argsByPid) {
		if (!exclude.has(pid) && hasUserDataDirArg(args, dir)) {
			pids.push(pid);
		}
	}
	return pids;
}

// TERM then KILL a set of pids, but only ones whose cmdline matches an expected pattern —
// guards against killing an unrelated process that happens to reuse a leaked pid.
async function killPids(pids, expectedPatterns) {
	const matches = pid => {
		const cmdline = readProcessArgs(pid);
		if (!cmdline) return false;
		return expectedPatterns.some(p => (p instanceof RegExp ? p.test(cmdline) : cmdline.includes(p)));
	};

	await terminatePids(pids.filter(matches));
}

async function terminatePids(targets) {
	for (const pid of targets) {
		try {
			process.kill(pid, 'SIGTERM');
		} catch {
			// Already gone
		}
	}

	if (!targets.length) return;

	await new Promise(resolve => setTimeout(resolve, 500));

	for (const pid of targets) {
		try {
			process.kill(pid, 0); // Throws if the process is gone
			process.kill(pid, 'SIGKILL');
		} catch {
			// Already gone
		}
	}
}

// KEEP: unchanged args prove the pid was not reused since the snapshot was taken
async function killUnchangedPids(snapshot) {
	const argsByPid = listProcessArgs();
	await terminatePids(snapshot.filter(p => argsByPid.get(p.pid) === p.args).map(p => p.pid));
}

function sweepOrphans() {
	try {
		const out = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' });
		const procs = [];
		const argsByPid = new Map();
		for (const line of out.split('\n')) {
			const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
			if (!m) continue;
			const pid = Number(m[1]);
			const ppid = Number(m[2]);
			const args = m[3];
			procs.push({ pid, ppid, args });
			argsByPid.set(pid, args);
		}

		const hasVSCodeParent = ppid => {
			const parentArgs = argsByPid.get(ppid);
			if (!parentArgs) return false;
			const lower = parentArgs.toLowerCase();
			return lower.includes('electron') || lower.includes('code') || lower.includes('.vscode-test');
		};

		// KEEP: crashpad and gsettings reparent to init while their VS Code still runs, so no parent check clears them
		const anyInspectorVSCode = procs.some(
			p =>
				p.args.includes('--user-data-dir=') &&
				(p.args.includes('vscode-agent-') || p.args.includes('/.vscode-test/')),
		);

		const toKill = [];
		for (const { pid, ppid, args } of procs) {
			if (args.includes('Xvfb')) continue;
			if (hasVSCodeParent(ppid)) continue; // Has a live VS Code/Electron parent — not orphaned

			const isCrashpad =
				args.includes('chrome_crashpad_handler') &&
				args.includes('--database=') &&
				args.includes('/.vscode-test/');
			const isGsettingsProxyMonitor =
				args.includes('gsettings') && args.includes('monitor') && args.includes('org.gnome.system.proxy');
			if (isCrashpad) {
				const crashpadUserDataDir = args.match(/--database=(.+?)\/Crashpad(?:\s|$)/)?.[1];
				if (
					crashpadUserDataDir != null &&
					!listVSCodeUsingUserDataDir(crashpadUserDataDir, argsByPid, new Set([pid])).length
				) {
					toKill.push(pid);
				}
			} else if (isGsettingsProxyMonitor && !anyInspectorVSCode) {
				const environ = readProcFile(pid, 'environ');
				if (environ?.includes('DISPLAY=:99')) toKill.push(pid);
			}
		}

		if (toKill.length) {
			void killPids(toKill, ['chrome_crashpad_handler', 'gsettings', '.vscode-test/', 'vscode-agent-']);
		}
	} catch {
		// Best-effort — never block a launch over this
	}
}

// =============================================================================
// Log searching
// =============================================================================
async function findLogs(dir, pattern, depth = 0) {
	if (depth > 5) return [];
	const results = [];
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		const { createInterface } = await import('node:readline');
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				results.push(...(await findLogs(full, pattern, depth + 1)));
				continue;
			}
			if (!entry.name.endsWith('.log') && !entry.name.includes('output')) continue;
			// Stream lines so log size doesn't bound per-call memory — VS Code logs
			// grow throughout a session, and read_logs is called frequently.
			const stream = createReadStream(full, { encoding: 'utf8' });
			const rl = createInterface({ input: stream, crlfDelay: Infinity });
			try {
				for await (const line of rl) {
					if (line.includes(pattern)) results.push(line.trim());
				}
			} catch {
				/* ignore unreadable log files */
			} finally {
				rl.close();
				stream.destroy();
			}
		}
	} catch {
		/* ignore inaccessible directories */
	}
	return results;
}

// =============================================================================
// Frame helpers — search all frames including webview iframes
// =============================================================================

/**
 * Get webview content frameLocators by navigating the live DOM.
 *
 * VS Code webviews use nested iframes:
 *   outer iframe (vscode-webview://...) → inner iframe (#active-frame)
 *
 * After a refresh, VS Code replaces #active-frame with a new iframe.
 * Playwright's page.frames() keeps stale references to the old iframe,
 * but frameLocator('#active-frame') always resolves from the current DOM.
 *
 * Returns an array of { frameLocator, outerFrame } for each webview.
 */
function getWebviewFrameLocators(currentPage) {
	const locators = [];
	for (const frame of currentPage.frames()) {
		if (frame.isDetached()) continue;
		const url = frame.url();
		if (!url.startsWith('vscode-webview://')) continue;
		// This is a webview outer frame. The actual content is in #active-frame.
		const activeFrame = frame.frameLocator('#active-frame');
		locators.push({ frameLocator: activeFrame, outerFrame: frame, url });
	}
	return locators;
}

/**
 * Detect a webview's GitLens root app element (e.g. `gl-commit-details-app`, `gl-graph-app`).
 *
 * Webview outer frames are only identified by an opaque `index.html?id=<uuid>` URL with no view
 * name, and `page.frames()` order is unstable — so neither `webview_index` nor `webview_url` can
 * reliably target a specific view. The rendered root element is the stable, content-based identity.
 * Returns the lowercased tag (e.g. "gl-commit-details-app") or undefined.
 */
async function detectWebviewRoot(frameLocator) {
	try {
		const tag = await frameLocator
			.locator('body')
			.evaluate(
				body => {
					const isRoot = t => /^GL-[A-Z0-9-]*-(?:APP|PAGE)$/.test(t);
					const queue = [...body.children];
					let guard = 0;
					while (queue.length > 0 && guard++ < 5000) {
						const el = queue.shift();
						if (isRoot(el.tagName)) return el.tagName.toLowerCase();
						for (const child of el.children) queue.push(child);
					}
					return null;
				},
				undefined,
				{ timeout: 1000 },
			)
			.catch(() => null);
		return tag ?? undefined;
	} catch {
		return undefined;
	}
}

async function queryAllFrames(currentPage, selector, action = 'text') {
	const results = [];
	// Main page
	try {
		const els = currentPage.locator(selector);
		const count = await els.count();
		for (let i = 0; i < count; i++) {
			if (action === 'click') {
				await els.nth(i).click({ timeout: 2000 });
				results.push({ frame: 'main', text: '(clicked)' });
				return results;
			} else {
				const text = await els
					.nth(i)
					.textContent({ timeout: 1000 })
					.catch(() => null);
				if (text?.trim()) results.push({ frame: 'main', text: text.trim() });
			}
		}
	} catch {}
	// Webview content via DOM-driven frameLocator (always resolves to live #active-frame)
	for (const { frameLocator, url } of getWebviewFrameLocators(currentPage)) {
		try {
			const els = frameLocator.locator(selector);
			const count = await els.count();
			for (let i = 0; i < count; i++) {
				if (action === 'click') {
					await els.nth(i).click({ timeout: 2000 });
					results.push({ frame: url.substring(0, 80), text: '(clicked)' });
					return results;
				} else {
					const text = await els
						.nth(i)
						.textContent({ timeout: 1000 })
						.catch(() => null);
					if (text?.trim()) results.push({ frame: url.substring(0, 80), text: text.trim() });
				}
			}
		} catch {}
	}
	// Fallback: also check non-webview subframes (e.g. extension editor iframes)
	for (const frame of currentPage.frames()) {
		if (frame.isDetached()) continue;
		const url = frame.url();
		if (url === 'about:blank' || url === currentPage.url() || url.startsWith('vscode-webview://')) continue;
		try {
			const els = frame.locator(selector);
			const count = await els.count();
			for (let i = 0; i < count; i++) {
				if (action === 'click') {
					await els.nth(i).click({ timeout: 2000 });
					results.push({ frame: url.substring(0, 80), text: '(clicked)' });
					return results;
				} else {
					const text = await els
						.nth(i)
						.textContent({ timeout: 1000 })
						.catch(() => null);
					if (text?.trim()) results.push({ frame: url.substring(0, 80), text: text.trim() });
				}
			}
		} catch {}
	}
	return results;
}

// =============================================================================
// Evaluator connect — HTTP bridge to extension host
// =============================================================================
async function connectEvaluator(app, { skipCache = false } = {}) {
	const connection = app._connection;
	const impl = connection.toImpl(app);
	const proc = impl._process;
	const serverRegex = /VSCodeTestServer listening on (http:\/\/[^\s]+)/;

	let match;
	if (!skipCache) {
		const recentLogs = impl._nodeConnection?._browserLogsCollector?.recentLogs() ?? [];
		match = recentLogs.map(s => s.match(serverRegex)).find(Boolean);
	}

	if (!match) {
		const readline = await import('node:readline');
		match = await new Promise((resolve, reject) => {
			const rl = readline.createInterface({ input: proc.stderr });
			const listeners = [];

			function addListener(emitter, event, handler) {
				emitter.on(event, handler);
				listeners.push({ emitter, event, handler });
			}

			function cleanup() {
				clearTimeout(timer);
				for (const l of listeners) l.emitter.removeListener(l.event, l.handler);
				listeners.length = 0;
				rl.close();
			}

			const timer = setTimeout(() => {
				cleanup();
				reject(new Error('Timeout waiting for VSCodeTestServer'));
			}, 30000);

			addListener(rl, 'line', line => {
				const m = line.match(serverRegex);
				if (m) {
					cleanup();
					resolve(m);
				}
			});
			addListener(proc, 'exit', () => {
				cleanup();
				reject(new Error('Process exited'));
			});
			addListener(proc, 'error', err => {
				cleanup();
				reject(err ?? new Error('Process error'));
			});
			addListener(rl, 'close', () => {
				cleanup();
				reject(new Error('Readline closed before VSCodeTestServer URL found'));
			});
		});
	}

	const serverUrl = match[1];
	return {
		serverUrl,
		async evaluate(fn, ...args) {
			const res = await fetch(`${serverUrl}/invoke`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ fn: fn.toString(), params: args.length ? args : undefined }),
			});
			if (!res.ok) {
				const text = await res.text().catch(() => '');
				throw new Error(`Evaluator request failed (${res.status}): ${text}`);
			}
			const data = await res.json();
			if (data.error) {
				const err = new Error(data.error.message);
				if (data.error.stack) err.stack = data.error.stack;
				throw err;
			}
			return data.result;
		},
	};
}

// =============================================================================
// Default VS Code settings (extension-agnostic base)
// =============================================================================
const defaultSettings = {
	'telemetry.telemetryLevel': 'off',
	'workbench.tips.enabled': false,
	'workbench.startupEditor': 'none',
	'workbench.enableExperiments': false,
	'workbench.welcomePage.walkthroughs.openOnInstall': false,
	'extensions.ignoreRecommendations': true,
	'extensions.autoUpdate': false,
	'update.mode': 'none',
	'files.simpleDialog.enable': true,
	'window.dialogStyle': 'custom',
};

function getUserExtensionsRoot(flavor) {
	if (process.env.VSCODE_EXTENSIONS) return path.resolve(process.env.VSCODE_EXTENSIONS);
	return path.join(os.homedir(), flavor === 'insiders' ? '.vscode-insiders' : '.vscode', 'extensions');
}

function compareVersions(a, b) {
	const pa = a.split('-')[0].split('.');
	const pb = b.split('-')[0].split('.');
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const diff = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
		if (diff !== 0) return diff;
	}
	return Number(!a.includes('-')) - Number(!b.includes('-'));
}

async function resolveLocalExtensions(ids, root) {
	let entries = [];
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch {}

	let obsolete = {};
	try {
		obsolete = JSON.parse(await readFile(path.join(root, '.obsolete'), 'utf8')) ?? {};
	} catch {}

	const resolved = [];
	const missing = [];
	for (const rawId of ids) {
		const id = rawId.toLowerCase();
		let best;
		for (const entry of entries) {
			if (!(entry.isDirectory() || entry.isSymbolicLink()) || obsolete[entry.name] === true) continue;
			if (!entry.name.toLowerCase().startsWith(`${id}-`)) continue;

			const dir = path.join(root, entry.name);
			let pkg;
			try {
				pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
			} catch {
				continue;
			}
			if (`${pkg.publisher}.${pkg.name}`.toLowerCase() !== id || typeof pkg.version !== 'string') continue;

			if (best == null || compareVersions(pkg.version, best.version) > 0) {
				best = {
					id: `${pkg.publisher}.${pkg.name}`,
					version: pkg.version,
					dir: dir,
					themes: pkg.contributes?.themes ?? [],
				};
			}
		}

		if (best == null) {
			missing.push(rawId);
		} else {
			resolved.push(best);
		}
	}

	if (missing.length) {
		throw new Error(
			`Extension${missing.length > 1 ? 's' : ''} not installed locally: ${missing.join(', ')} (searched ${root})`,
		);
	}
	return resolved;
}

function fileUriJson(fsPath) {
	const url = pathToFileURL(fsPath);
	return { $mid: 1, fsPath: fsPath, external: url.href, path: decodeURIComponent(url.pathname), scheme: 'file' };
}

async function seedExtensions(resolved, extensionsDir) {
	const manifestPath = path.join(extensionsDir, 'extensions.json');
	let manifest = [];
	try {
		const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
		if (Array.isArray(parsed)) manifest = parsed;
	} catch {}

	for (const ext of resolved) {
		const dest = path.join(extensionsDir, path.basename(ext.dir));
		await cp(await realpath(ext.dir), dest, { recursive: true, force: true });

		const id = ext.id.toLowerCase();
		manifest = manifest.filter(e => e?.identifier?.id?.toLowerCase() !== id);
		manifest.push({
			identifier: { id: ext.id },
			version: ext.version,
			location: fileUriJson(dest),
			relativeLocation: path.basename(dest),
		});
	}
	await writeFile(manifestPath, JSON.stringify(manifest));
}

async function readEditorBackground() {
	return page.evaluate(() => {
		const el = document.querySelector('.monaco-workbench');
		return el ? getComputedStyle(el).getPropertyValue('--vscode-editor-background').trim() : '';
	});
}

function getThemeClass(extensions, theme) {
	for (const ext of extensions) {
		const match = ext.themes.find(t => (t.id ?? t.label) === theme);
		if (typeof match?.path !== 'string') continue;

		// SEE: toCSSSelector in vscode src/vs/workbench/services/themes/common/colorThemeData.ts
		const selector = `${ext.id}-${match.path.replace(/^\.\//, '')}`.replace(/[^_a-zA-Z0-9-]/g, '-');
		return /^[0-9-]/.test(selector) ? `_${selector}` : selector;
	}
	return undefined;
}

async function waitForWorkbenchClass(themeClass, timeout) {
	try {
		await page.waitForFunction(
			c => document.querySelector('.monaco-workbench')?.classList.contains(c),
			themeClass,
			{ timeout: timeout },
		);
		return true;
	} catch {
		return false;
	}
}

async function ensureColorTheme(theme, settingsPath, extensions) {
	try {
		const themeClass = getThemeClass(extensions, theme);
		if (themeClass == null) {
			return `Theme: ${theme} — editor background ${await readEditorBackground()} (not verified: no launch extension contributes this theme)`;
		}

		let note = '';
		const applied = await page.evaluate(
			c => document.querySelector('.monaco-workbench')?.classList.contains(c),
			themeClass,
		);
		if (!applied) {
			const current = await readFile(settingsPath, 'utf8');
			// KEEP: an identical rewrite fires no config change, so swap to another theme and back
			await writeFile(
				settingsPath,
				JSON.stringify({ ...JSON.parse(current), 'workbench.colorTheme': 'Default Dark Modern' }, null, '\t'),
			);
			await page.waitForTimeout(1000);
			await writeFile(settingsPath, current);
			note = (await waitForWorkbenchClass(themeClass, 5000))
				? ' (re-applied after startup)'
				: ' (NOT applied — the workbench is still on another theme)';
		}
		return `Theme: ${theme} — editor background ${await readEditorBackground()}${note}`;
	} catch (e) {
		return `Theme: ${theme} — check failed: ${e.message}`;
	}
}

// =============================================================================
// Console listener helper — attaches console+pageerror capture to a page.
// Used by `launch` and the screenshot fallback path that re-acquires `page`.
// In-place trim via shift() avoids the per-message slice allocation churn
// that would otherwise fire on every console event past MAX_CONSOLE_ENTRIES.
// =============================================================================
function attachConsoleListeners(currentPage) {
	// Idempotent: callers (launch, screenshot fallback) may invoke this on the
	// same Page instance multiple times; clear our prior listeners so they don't
	// stack into N-times-amplified pushes per console event.
	currentPage.removeAllListeners('console');
	currentPage.removeAllListeners('pageerror');
	currentPage.on('console', msg => {
		consoleBuffer.push({
			type: msg.type(),
			text: msg.text(),
			url: msg.location()?.url ?? '',
			timestamp: Date.now(),
		});
		while (consoleBuffer.length > MAX_CONSOLE_ENTRIES) consoleBuffer.shift();
	});
	currentPage.on('pageerror', error => {
		consoleBuffer.push({
			type: 'error',
			text: `${error.name}: ${error.message}`,
			url: '',
			timestamp: Date.now(),
		});
		while (consoleBuffer.length > MAX_CONSOLE_ENTRIES) consoleBuffer.shift();
	});
}

// =============================================================================
// Cleanup helper
// =============================================================================
let cleaningUp = false;
async function cleanup() {
	if (cleaningUp) return;
	cleaningUp = true;
	try {
		if (electronApp && page && originalWindowSize) {
			try {
				const win = await electronApp.browserWindow(page);
				await win.evaluate(
					(w, [width, height]) => w.setContentSize(width, height),
					[originalWindowSize.width, originalWindowSize.height],
				);
			} catch {
				// Window may already be closing — safe to ignore
			}
		}
		let electronPid;
		try {
			electronPid = electronApp?.process?.()?.pid;
		} catch {
			electronPid = undefined;
		}
		const ownPids = electronPid ? [...listDescendants(electronPid), electronPid] : [];
		const argsBeforeClose = listProcessArgs();
		const ownProcesses = ownPids
			.filter(pid => argsBeforeClose.has(pid))
			.map(pid => ({ pid: pid, args: argsBeforeClose.get(pid) }));
		// KEEP: close() only exits the Electron main — crashpad, gsettings and ext-host children (git, language
		// servers, pty shells) outlive it, and crashpad/gsettings detach to init, so reap them from the snapshot
		await electronApp?.close().catch(() => {});
		await killUnchangedPids(ownProcesses).catch(() => {});
		if (process.platform === 'linux') {
			await killPids(ownPids, ['chrome_crashpad_handler', 'gsettings', '.vscode-test/', 'vscode-agent-']).catch(
				() => {},
			);
		}
		// KEEP: scoped to this session's own dirs — other agents' inspector sessions must survive. A named
		// session's dir is ours only once our Electron started, and never while a foreign VS Code still uses it.
		const ownDirs = [tempDir];
		if (
			sessionDir != null &&
			electronPid &&
			!listVSCodeUsingUserDataDir(userDataDir, undefined, new Set(ownProcesses.map(p => p.pid))).length
		) {
			ownDirs.push(sessionDir);
		}
		for (const ownDir of ownDirs) {
			if (ownDir == null) continue;

			// KEEP: trailing separator — session "foo" must not match session "foo-bar"'s dir
			const ownPrefix = `${ownDir}${path.sep}`;
			await killPids(listProcessesUsing(ownPrefix), [ownPrefix]).catch(() => {});
		}
	} finally {
		electronApp = null;
		page = null;
		evaluateFn = null;
		// Only the throwaway dir is removed — a persisted session's user data (and its signed-in
		// account) must survive teardown, which is the entire point of naming it.
		if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		tempDir = null;
		sessionDir = null;
		lastAccount = null;
		userDataDir = null;
		launchTime = null;
		consoleBuffer = [];
		originalWindowSize = null;
		sessionConfig = {};
		// Drop the ChildProcess reference. Xvfb itself stays running on :99 so the
		// next launch reuses it via the xdpyinfo check in ensureDisplay().
		xvfbProcess = null;
		state = 'idle';
		cleaningUp = false;
	}
}

// =============================================================================
// Helper: require ready state
// =============================================================================
function requireReady() {
	if (state !== 'ready' || !page) {
		throw new Error('No VS Code instance running. Call the "launch" tool first.');
	}
}

function textResult(text) {
	return { content: [{ type: 'text', text }] };
}

// Soft cap on evaluate/evaluate_in_webview returns — the bridge doesn't cap output, so a stray
// innerHTML/whole-DOM return can blow up token cost. Project only needed fields in the expression.
const MAX_EVALUATE_RESULT_CHARS = 20000;
function evaluateResult(value) {
	let json = JSON.stringify(value, null, 2);
	if (typeof json === 'string' && json.length > MAX_EVALUATE_RESULT_CHARS) {
		const dropped = json.length - MAX_EVALUATE_RESULT_CHARS;
		json = `${json.slice(0, MAX_EVALUATE_RESULT_CHARS)}\n… [truncated ${dropped} chars — return only the fields you need in the expression]`;
	}
	return textResult(`Result: ${json}`);
}

const MAX_SCREENSHOT_DIMENSION = 1920; // hard ceiling (Claude multi-image dimension limit)
// Image *tokens* scale with pixel count (≈ w×h/750), not file size — so the real cost lever is
// resolution. Default full-window shots (~1440×900) to a smaller longest side; raise per-call for
// pixel-detail. Format compression (WebP default) is a secondary bytes-only win (transcript/re-ship).
const DEFAULT_SCREENSHOT_DIMENSION = 1280;
const DEFAULT_SCREENSHOT_FORMAT = 'webp';
const DEFAULT_SCREENSHOT_QUALITY = 80;

/**
 * Downscale (image tokens scale with resolution) and encode a screenshot via sharp (already a
 * project dependency). Always runs so full-window shots shrink to `maxDimension`; PNG is opt-in
 * for pixel-exact needs.
 */
async function encodeScreenshot(buffer, opts = {}) {
	const maxDimension = Math.min(opts.maxDimension || DEFAULT_SCREENSHOT_DIMENSION, MAX_SCREENSHOT_DIMENSION);
	const format = opts.format ?? DEFAULT_SCREENSHOT_FORMAT;
	const quality = opts.quality ?? DEFAULT_SCREENSHOT_QUALITY;
	const sharp = (await import('sharp')).default;
	let pipeline = sharp(buffer).resize({
		width: maxDimension,
		height: maxDimension,
		fit: 'inside',
		withoutEnlargement: true,
	});
	let mimeType;
	if (format === 'png') {
		pipeline = pipeline.png();
		mimeType = 'image/png';
	} else if (format === 'jpeg') {
		pipeline = pipeline.jpeg({ quality });
		mimeType = 'image/jpeg';
	} else {
		pipeline = pipeline.webp({ quality });
		mimeType = 'image/webp';
	}
	return { data: await pipeline.toBuffer(), mimeType };
}

async function imageResult(buffer, opts) {
	const { data, mimeType } = await encodeScreenshot(buffer, opts);
	return {
		content: [{ type: 'image', data: data.toString('base64'), mimeType }],
	};
}

function errorResult(message) {
	return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

const defaultHighlightColor = '#b78cff';
const defaultHighlightPadding = 12;
// KEEP: fitted (in CSS px) to the release-note reference image: 2px stroke, 8px outer radius, 25% glow at the stroke
const highlightStyle = { stroke: 2, radius: 8, blurSigma: 6.5, glowOpacity: 0.5 };

function wantsComposedScreenshot(args) {
	return (
		args.selector != null ||
		args.clip != null ||
		args.save_path != null ||
		args.highlights != null ||
		args.clean === true ||
		args.park_mouse != null
	);
}

async function blurActiveElements() {
	const frames = page
		.frames()
		.filter(f => !f.isDetached())
		.reverse();
	for (const frame of frames) {
		await Promise.race([
			frame
				.evaluate(() => {
					const chain = [];
					let el = document.activeElement;
					while (el != null && el !== document.body) {
						chain.push(el);
						el = el.shadowRoot?.activeElement ?? null;
					}
					for (const e of chain.reverse()) {
						e.blur?.();
					}
				})
				.catch(() => {}),
			new Promise(r => setTimeout(r, 1000)),
		]);
	}
}

function roundedRectPath(x, y, w, h, r) {
	const rr = Math.max(0, Math.min(r, w / 2, h / 2));
	return `M${x + rr},${y}H${x + w - rr}A${rr},${rr} 0 0 1 ${x + w},${y + rr}V${y + h - rr}A${rr},${rr} 0 0 1 ${x + w - rr},${y + h}H${x + rr}A${rr},${rr} 0 0 1 ${x},${y + h - rr}V${y + rr}A${rr},${rr} 0 0 1 ${x + rr},${y}Z`;
}

async function drawHighlights(buffer, cssBoxes, color, cssWidth) {
	const sharp = (await import('sharp')).default;
	const { width, height, hasAlpha } = await sharp(buffer).metadata();
	const s = width / cssWidth;
	const sw = Math.max(1, Math.round(highlightStyle.stroke * s));
	const radius = highlightStyle.radius * s;
	const sigma = highlightStyle.blurSigma * s;
	const margin = Math.ceil(sigma * 4);

	const canvasWidth = width + margin * 2;
	const canvasHeight = height + margin * 2;
	const region = `x="${-margin}" y="${-margin}" width="${canvasWidth}" height="${canvasHeight}"`;

	const notes = [];
	const defs = [
		`<filter id="glow" filterUnits="userSpaceOnUse" ${region}><feGaussianBlur stdDeviation="${sigma}"/></filter>`,
	];
	const layers = [];
	for (const [i, box] of cssBoxes.entries()) {
		const n = box.n ?? i + 1;
		let x0 = Math.round(box.x * s);
		let y0 = Math.round(box.y * s);
		let x1 = Math.round((box.x + box.width) * s);
		let y1 = Math.round((box.y + box.height) * s);
		if (x1 <= 0 || y1 <= 0 || x0 >= width || y0 >= height) {
			notes.push(`Highlight ${n} skipped: it lies outside the image`);
			continue;
		}

		const clampedSides = [];
		if (x0 < 0) {
			x0 = 0;
			clampedSides.push('left');
		}
		if (y0 < 0) {
			y0 = 0;
			clampedSides.push('top');
		}
		if (x1 > width) {
			x1 = width;
			clampedSides.push('right');
		}
		if (y1 > height) {
			y1 = height;
			clampedSides.push('bottom');
		}
		if (x1 - x0 <= sw * 2 || y1 - y0 <= sw * 2) {
			notes.push(
				`Highlight ${n} skipped: ${clampedSides.length ? 'the part inside the image is' : 'it is'} too small to outline`,
			);
			continue;
		}
		if (clampedSides.length) notes.push(`Highlight ${n} clamped on: ${clampedSides.join(', ')}`);

		const w = x1 - x0;
		const h = y1 - y0;
		const outer = roundedRectPath(x0, y0, w, h, radius);
		const inner = roundedRectPath(x0 + sw, y0 + sw, w - sw * 2, h - sw * 2, radius - sw);
		const frame = `M${x0 - margin},${y0 - margin}H${x1 + margin}V${y1 + margin}H${x0 - margin}Z`;
		defs.push(
			`<mask id="out${i}" maskUnits="userSpaceOnUse" ${region}><rect ${region} fill="white"/><path d="${outer}" fill="black"/></mask>`,
			`<clipPath id="in${i}"><path d="${inner}"/></clipPath>`,
		);
		layers.push(
			`<g mask="url(#out${i})"><path d="${outer}" fill="${color}" fill-opacity="${highlightStyle.glowOpacity}" filter="url(#glow)"/></g>`,
			`<g clip-path="url(#in${i})"><path d="${frame}${inner}" fill-rule="evenodd" fill="${color}" fill-opacity="${highlightStyle.glowOpacity}" filter="url(#glow)"/></g>`,
			`<path d="${outer}${inner}" fill-rule="evenodd" fill="${color}"/>`,
		);
	}

	// KEEP: librsvg drops blur source outside the SVG canvas, so draw on a canvas padded by the blur margin
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}" viewBox="${-margin} ${-margin} ${canvasWidth} ${canvasHeight}"><defs>${defs.join('')}</defs>${layers.join('')}</svg>`;
	const padded = await sharp(buffer)
		.extend({
			top: margin,
			bottom: margin,
			left: margin,
			right: margin,
			background: { r: 0, g: 0, b: 0, alpha: 0 },
		})
		.composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
		.raw()
		.toBuffer({ resolveWithObject: true });
	let pipeline = sharp(padded.data, { raw: padded.info }).extract({
		left: margin,
		top: margin,
		width: width,
		height: height,
	});
	if (!hasAlpha) pipeline = pipeline.removeAlpha();
	return { data: await pipeline.png().toBuffer(), notes: notes };
}

async function captureComposedScreenshot(args, encodeOpts) {
	const highlights = args.highlights ?? [];
	for (const [i, h] of highlights.entries()) {
		const rect = [h.x, h.y, h.width, h.height];
		const hasRect = rect.every(Number.isFinite);
		const anyRect = rect.some(v => v != null);
		if (h.selector != null ? anyRect : !hasRect) {
			throw new Error(`Highlight ${i + 1} needs either a selector or all of x, y, width and height`);
		}
	}
	const color = args.highlight_color ?? defaultHighlightColor;
	if (!/^(#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]+|rgba?\([\d\s.,%]+\))$/.test(color)) {
		throw new Error(`Invalid highlight_color "${color}" — use a hex, rgb()/rgba() or named color`);
	}
	if (args.save_path != null && path.extname(args.save_path).toLowerCase() !== '.png') {
		throw new Error(`save_path must end in .png (got "${args.save_path}")`);
	}

	let scope = page;
	let scopeName = 'the workbench';
	let frameBox;
	if (args.target === 'webview' && (args.webview_title || args.webview_url || args.webview_index != null)) {
		const webview = await findWebviewFrameLocator({
			title: args.webview_title,
			url: args.webview_url,
			index: args.webview_index,
			extensionId: sessionConfig.extensionId,
		});
		if (webview == null) throw new Error('No webview matched webview_title / webview_url / webview_index');

		frameBox = await (await webview.outerFrame.frameElement()).boundingBox();
		if (frameBox == null) throw new Error('The matched webview is not visible');

		scope = webview.frameLocator;
		scopeName = 'the webview';
	}

	const resolveBox = async (selector, label) => {
		const box = await scope
			.locator(selector)
			.first()
			.boundingBox({ timeout: 2000 })
			.catch(() => null);
		if (box == null || box.width === 0 || box.height === 0) {
			throw new Error(`${label} "${selector}" matched no visible element in ${scopeName}`);
		}
		return box;
	};
	const win = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
	const getOrigin = async () =>
		args.selector != null
			? resolveBox(args.selector, 'selector')
			: (frameBox ?? { x: 0, y: 0, width: win.width, height: win.height });

	if (args.clean) await blurActiveElements();
	if (args.park_mouse != null) {
		const o = await getOrigin();
		await page.mouse.move(o.x + args.park_mouse.x, o.y + args.park_mouse.y);
	}
	if (args.clean || args.park_mouse != null) await page.waitForTimeout(150);

	const origin = await getOrigin();
	const rect = args.clip
		? { x: origin.x + args.clip.x, y: origin.y + args.clip.y, width: args.clip.width, height: args.clip.height }
		: origin;
	// KEEP: snap outward to whole CSS px; Playwright floors a fractional clip width/height (enclosingIntSize)
	const snap = r => ({
		x0: Math.floor(r.x + 1e-3),
		y0: Math.floor(r.y + 1e-3),
		x1: Math.ceil(r.x + r.width - 1e-3),
		y1: Math.ceil(r.y + r.height - 1e-3),
	});
	const boundsName = frameBox != null ? 'the webview' : 'the window';
	const bounds = { x0: 0, y0: 0, x1: win.width, y1: win.height };
	if (frameBox != null) {
		const frame = snap(frameBox);
		bounds.x0 = Math.max(bounds.x0, frame.x0);
		bounds.y0 = Math.max(bounds.y0, frame.y0);
		bounds.x1 = Math.min(bounds.x1, frame.x1);
		bounds.y1 = Math.min(bounds.y1, frame.y1);
	}
	const crop = snap(rect);
	const x0 = Math.max(bounds.x0, crop.x0);
	const y0 = Math.max(bounds.y0, crop.y0);
	const x1 = Math.min(bounds.x1, crop.x1);
	const y1 = Math.min(bounds.y1, crop.y1);
	if (x1 <= x0 || y1 <= y0) throw new Error(`The crop rectangle lies entirely outside ${boundsName}`);

	const notes = [];
	const clampedSides = [
		crop.x0 < bounds.x0 && 'left',
		crop.y0 < bounds.y0 && 'top',
		crop.x1 > bounds.x1 && 'right',
		crop.y1 > bounds.y1 && 'bottom',
	].filter(Boolean);
	if (clampedSides.length) notes.push(`Crop clamped to ${boundsName} on: ${clampedSides.join(', ')}`);

	const boxes = [];
	for (const [i, h] of highlights.entries()) {
		let box =
			h.selector != null
				? await resolveBox(h.selector, `Highlight ${i + 1} selector`)
				: { x: origin.x + h.x, y: origin.y + h.y, width: h.width, height: h.height };
		if (h.selector != null && frameBox != null) {
			const bx0 = Math.max(box.x, frameBox.x);
			const by0 = Math.max(box.y, frameBox.y);
			const bx1 = Math.min(box.x + box.width, frameBox.x + frameBox.width);
			const by1 = Math.min(box.y + box.height, frameBox.y + frameBox.height);
			if (bx1 <= bx0 || by1 <= by0) {
				notes.push(`Highlight ${i + 1} skipped: its element lies outside the webview`);
				continue;
			}
			const frameSides = [
				bx0 > box.x && 'left',
				by0 > box.y && 'top',
				bx1 < box.x + box.width && 'right',
				by1 < box.y + box.height && 'bottom',
			].filter(Boolean);
			if (frameSides.length) {
				notes.push(`Highlight ${i + 1} element clamped to the webview on: ${frameSides.join(', ')}`);
				box = { x: bx0, y: by0, width: bx1 - bx0, height: by1 - by0 };
			}
		}
		const pad = h.padding ?? defaultHighlightPadding;
		boxes.push({
			n: i + 1,
			x: box.x - pad - x0,
			y: box.y - pad - y0,
			width: box.width + pad * 2,
			height: box.height + pad * 2,
		});
	}

	let data = await page.screenshot({
		clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
		scale: args.save_path != null ? 'device' : (args.scale ?? 'device'),
	});
	if (boxes.length) {
		const drawn = await drawHighlights(data, boxes, color, x1 - x0);
		data = drawn.data;
		notes.push(...drawn.notes);
	}

	if (args.save_path != null) {
		const savePath = path.resolve(args.save_path);
		await mkdir(path.dirname(savePath), { recursive: true });
		await writeFile(savePath, data);
		// SEE: PNG IHDR stores width/height as big-endian uint32 at byte offsets 16 and 20
		notes.unshift(`Saved ${savePath} (${data.readUInt32BE(16)}x${data.readUInt32BE(20)} px)`);
		if (args.scale === 'css') {
			const sharp = (await import('sharp')).default;
			data = await sharp(data)
				.resize({ width: x1 - x0, height: y1 - y0, fit: 'fill' })
				.png()
				.toBuffer();
		}
	}

	const preview = await imageResult(data, encodeOpts);
	if (notes.length) preview.content.unshift({ type: 'text', text: notes.join('\n') });
	return preview;
}

// =============================================================================
// Find webview frameLocator by index/url/title (returns the live #active-frame locator)
// Precedence: index → url → title → first-with-content
// =============================================================================
async function findWebviewFrameLocator({ title, url: urlMatch, index, root, extensionId } = {}) {
	requireReady();
	const webviews = getWebviewFrameLocators(page);

	const filtered = extensionId
		? webviews.filter(
				w => w.url.includes(`extensionId=${extensionId}`) || w.url.includes(encodeURIComponent(extensionId)),
			)
		: webviews;

	// Match by GitLens root app element (e.g. "commitDetails" → gl-commit-details-app). Content-based,
	// so it's stable regardless of frame order/dimensions/uuid. Non-alphanumerics are stripped from
	// both sides, so "commitDetails", "commit-details", and "gl-commit-details-app" all match.
	const matchRoot = async needleRaw => {
		const needle = needleRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
		if (!needle) return null;
		for (const entry of filtered) {
			const r = (await detectWebviewRoot(entry.frameLocator))?.replace(/[^a-z0-9]/g, '') ?? '';
			if (r && r.includes(needle)) return { frameLocator: entry.frameLocator, outerFrame: entry.outerFrame };
		}
		return null;
	};

	if (index != null) {
		const entry = filtered[index];
		return entry ? { frameLocator: entry.frameLocator, outerFrame: entry.outerFrame } : null;
	}

	if (root) {
		const match = await matchRoot(root);
		if (match) return match;
	}

	if (urlMatch) {
		const needle = urlMatch.toLowerCase();
		const entry = filtered.find(w => w.url.toLowerCase().includes(needle));
		if (entry) return { frameLocator: entry.frameLocator, outerFrame: entry.outerFrame };
		// Fall back to root-app match so `webview_url: "commitDetails"` targets gl-commit-details-app
		// (outer-frame URLs carry only an opaque uuid, never the view name).
		const match = await matchRoot(urlMatch);
		if (match) return match;
	}

	if (title) {
		for (const entry of filtered) {
			const t = await entry.outerFrame.title().catch(() => '');
			if (t && t.toLowerCase().includes(title.toLowerCase())) {
				return { frameLocator: entry.frameLocator, outerFrame: entry.outerFrame };
			}
		}
	}

	if (!title && !urlMatch && index == null && !root) {
		for (const entry of filtered) {
			const bodyText = await entry.frameLocator
				.locator('body')
				.textContent({ timeout: 500 })
				.catch(() => '');
			if (bodyText) return { frameLocator: entry.frameLocator, outerFrame: entry.outerFrame };
		}
	}
	return null;
}

// =============================================================================
// Account / subscription simulation
// =============================================================================
// Friendly plan name -> `SimulationState` payload for the `gitlens.plus.simulate.subscription`
// command (src/plus/gk/__debug__accountDebug.ts).
//
// `state` is the numeric `SubscriptionState` const enum (src/constants.subscription.ts). Nothing
// coerces names to numbers — passing `state: "Paid"` falls through every comparison in
// getSimulatedCheckInResponse and silently yields TrialExpired. Keeping the mapping here is the
// whole reason this tool exists, so callers never hand-build the payload.
const accountPlans = {
	pro: { state: 6, planId: 'pro' },
	advanced: { state: 6, planId: 'advanced' },
	business: { state: 6, planId: 'teams' }, // "Business" is still `teams` on the wire
	enterprise: { state: 6, planId: 'enterprise' },
	student: { state: 6, planId: 'student' },
	'paid-expired': { state: 6, expiredPaid: true },
	trial: { state: 3 },
	'trial-advanced': { state: 3, planId: 'advanced' },
	'trial-student': { state: 3, planId: 'student' },
	'trial-expired': { state: 4 },
	'trial-reactivatable': { state: 5 },
	'verification-required': { state: -1 },
	community: { state: 0 },
	none: { state: null },
};
const accountPlanNames = Object.keys(accountPlans);
// Only these accept `reactivatedTrial` — `trial-expired`/`trial-reactivatable` are past-tense states
const reactivatablePlans = ['trial', 'trial-advanced', 'trial-student'];

function requireEvaluator(toolName) {
	if (!evaluateFn) {
		throw new Error(
			`"${toolName}" needs the evaluator bridge. Relaunch with with_evaluator: true and ensure the E2E runner is built.`,
		);
	}
}

/** Applies a `SimulationState` payload; returns the command's verdict (true = started, false = stopped). */
async function applyAccountPlan(payload) {
	return evaluateFn((vscode, p) => vscode.commands.executeCommand('gitlens.plus.simulate.subscription', p), payload);
}

/** Reads the current account/subscription. Returns null when unavailable (non-debug build, no bridge). */
async function readAccountStatus() {
	if (!evaluateFn) return null;
	try {
		return (await evaluateFn(vscode => vscode.commands.executeCommand('gitlens.plus.accountStatus'))) ?? null;
	} catch {
		return null;
	}
}

function formatAccountStatus(status) {
	if (status == null) return 'unavailable (needs a DEBUG build and the evaluator bridge)';

	const parts = [`${status.planName} (${status.stateName})`];
	parts.push(status.signedIn ? 'signed in' : 'not signed in');
	if (status.account != null) {
		parts.push(`account ${status.account.name}${status.account.email ? ` <${status.account.email}>` : ''}`);
	}
	if (status.organization) parts.push(`org ${status.organization}`);
	if (status.simulating != null) parts.push('simulated');
	return parts.join(', ');
}

// =============================================================================
// MCP Server setup
// =============================================================================
const server = new McpServer({
	name: 'vscode-inspector',
	version: '0.1.0',
});

// --- launch ------------------------------------------------------------------
server.tool(
	'launch',
	"Launch VS Code with an extension loaded for inspection. Starts a persistent session. On macOS the window opens on a display other than the cursor's without taking focus; set VSCODE_INSPECTOR_DISPLAY=cursor for the old behavior or a 1-based left-to-right display number to pin one.",
	{
		workspace_path: z.string().optional().describe('Path to open as workspace (default: extension root)'),
		extension_path: z.string().optional().describe('Path to the extension to load (default: cwd)'),
		extension_id: z.string().optional().describe('Extension ID for webview frame filtering'),
		settings: z.object({}).passthrough().optional().describe('VS Code settings to apply (merged with defaults)'),
		with_evaluator: z
			.boolean()
			.optional()
			.describe('Enable HTTP evaluator bridge for vscode API access (default: true)'),
		download_vscode: z.boolean().optional().describe('Download a portable VS Code binary (for WSL/SSH/CI)'),
		vscode_path: z.string().optional().describe('Explicit path to VS Code Electron binary'),
		activation_wait: z
			.number()
			.optional()
			.describe('Milliseconds to wait for extension activation (default: from config or 8000)'),
		flavor: z.enum(['stable', 'insiders']).optional().describe('VS Code variant (default: stable)'),
		screen_resolution: z
			.string()
			.optional()
			.describe('Xvfb screen resolution for headless Linux (e.g. "2560x1440x24", default: "1920x1080x24")'),
		disable_site_isolation: z
			.boolean()
			.optional()
			.describe(
				'Disable site isolation and web security (OOPIF workaround). Only use if webview frame access fails. Disables CORS/CSP — webviews may behave differently than production.',
			),
		log_level: z
			.enum(['trace', 'debug', 'info', 'warn', 'error', 'off'])
			.optional()
			.describe(
				"Log level for the loaded extension's output channels (default: 'debug'). Channels default to 'info', which filters out `@debug`/`@trace` logging; raising this makes that runtime logging capturable via `read_logs`. Scoped to the extension so VS Code core logs stay quiet.",
			),
		commands: z
			.array(z.string())
			.optional()
			.describe(
				'VS Code command IDs to run once, in order, after activation (e.g. ["gitlens.showGraph"]). Saves a separate execute_command round-trip + manual wait on every launch.',
			),
		session: z
			.string()
			.optional()
			.describe(
				'Name a persisted session (letters, digits, dash, underscore). Its VS Code user data is kept under .vscode-test/agent-sessions/<name>/ and survives teardown, so a real GitKraken account signed in via the "sign_in" tool carries across runs. Omit for the default throwaway session.',
			),
		account: z
			.enum(accountPlanNames)
			.optional()
			.describe(
				'Simulate a subscription right after activation, so Pro-gated features are usable without a separate set_account round-trip. See the set_account tool for what each plan means.',
			),
		extensions: z
			.array(z.string())
			.optional()
			.describe(
				'IDs (publisher.name) of extensions installed in your own VS Code to copy into the session, e.g. a theme: ["daylerees.rainglow"]. Read from ~/.vscode/extensions (~/.vscode-insiders/extensions for flavor "insiders"; $VSCODE_EXTENSIONS overrides); the highest installed version wins. An ID that is not installed fails the launch before VS Code starts.',
			),
		device_scale_factor: z
			.number()
			.positive()
			.optional()
			.describe(
				"Force the window device scale factor (e.g. 2 for 2x screenshots on a 1x display). Default: the display's own.",
			),
	},
	async args => {
		if (state === 'ready') {
			return errorResult('VS Code is already running. Call "teardown" first, or use "get_status" to check.');
		}
		if (state === 'launching') {
			return errorResult('VS Code is currently launching. Please wait.');
		}

		state = 'launching';
		try {
			if (tempDir != null || sessionDir != null) {
				await cleanup();
				state = 'launching';
			}

			// Reap anything a prior SIGKILLed inspector run leaked (crashpad_handler /
			// gsettings proxy-monitor) before starting a new one.
			if (process.platform === 'linux') sweepOrphans();

			const extensionPath = path.resolve(args.extension_path ?? process.cwd());
			const agentConfig = loadAgentConfig(extensionPath);
			const withEvaluator = args.with_evaluator ?? true;
			const flavor = args.flavor ?? 'stable';
			const activationWait = args.activation_wait ?? agentConfig.activationWait ?? 8000;
			const workspace = args.workspace_path ? path.resolve(args.workspace_path) : extensionPath;
			const localExtensions = args.extensions?.length
				? await resolveLocalExtensions(args.extensions, getUserExtensionsRoot(flavor))
				: [];

			sessionConfig = {
				extensionPath,
				extensionId: args.extension_id ?? agentConfig.extensionId,
				withEvaluator,
			};

			// Resolve VS Code binary
			let vscodePath;
			if (args.download_vscode) {
				const { downloadAndUnzipVSCode } = await import('@vscode/test-electron/out/download.js');
				vscodePath = await downloadAndUnzipVSCode(flavor === 'insiders' ? 'insiders' : 'stable');
			} else {
				vscodePath = findVSCode(args.vscode_path, flavor);
			}

			const { _electron } = await import('@playwright/test');

			// Session directories. A named session lives under .vscode-test/ (already gitignored) and
			// is kept across teardowns so a signed-in account carries between runs; an unnamed one is a
			// throwaway temp dir that cleanup() removes, which is the long-standing default.
			let extensionsDir;
			if (args.session != null) {
				if (!/^[A-Za-z0-9_-]+$/.test(args.session)) {
					throw new Error(
						`Invalid session name "${args.session}" — use only letters, digits, dashes and underscores.`,
					);
				}

				sessionDir = path.join(extensionPath, '.vscode-test', 'agent-sessions', args.session);
				userDataDir = path.join(sessionDir, 'user-data');
				extensionsDir = path.join(sessionDir, 'extensions');

				const livePids = listVSCodeUsingUserDataDir(userDataDir);
				if (livePids.length) {
					throw new Error(
						`Session "${args.session}" is already in use by a running VS Code (pid ${livePids.join(', ')}) — likely another agent's. Pass a different session name.`,
					);
				}
			} else {
				tempDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'vscode-agent-')));
				userDataDir = path.join(tempDir, 'user-data');
				extensionsDir = path.join(tempDir, 'extensions');
			}
			sessionConfig.session = args.session ?? null;

			const settingsDir = path.join(userDataDir, 'User');
			await mkdir(settingsDir, { recursive: true });
			await mkdir(extensionsDir, { recursive: true });
			if (localExtensions.length) await seedExtensions(localExtensions, extensionsDir);

			// Write settings
			const settings = {
				...defaultSettings,
				...(agentConfig.settings ?? {}),
				...(args.settings ?? {}),
			};
			await writeFile(path.join(settingsDir, 'settings.json'), JSON.stringify(settings, null, '\t'));

			// Build launch args
			const launchArgs = [
				'--no-sandbox',
				'--disable-gpu-sandbox',
				'--disable-updates',
				'--skip-welcome',
				'--skip-release-notes',
				'--disable-workspace-trust',
				`--extensionDevelopmentPath=${extensionPath}`,
				`--extensions-dir=${extensionsDir}`,
				`--user-data-dir=${userDataDir}`,
			];

			if (args.device_scale_factor != null) {
				launchArgs.push(`--force-device-scale-factor=${args.device_scale_factor}`);
			}

			if (sessionDir != null) {
				// Store secrets in an encrypted file inside the session dir rather than an OS keyring,
				// which isn't reachable under Xvfb. Without this the signed-in GitKraken session would
				// not survive teardown, defeating the point of a named session.
				launchArgs.push('--password-store=basic');
			}

			if (args.disable_site_isolation) {
				launchArgs.push('--disable-site-isolation-trials', '--disable-web-security');
			}

			// Default the loaded extension's output-channel log level to `debug` so its `@debug`/`@trace`
			// logging is written and capturable via `read_logs` (channels default to `info`, which filters
			// it out). Scoped to the extension (`<id>=<level>`) so VS Code core logs stay quiet; falls back
			// to a global level if no extension id is known. Pass `log_level: 'info'` to opt out.
			const logLevel = args.log_level ?? 'debug';
			launchArgs.push('--log', sessionConfig.extensionId ? `${sessionConfig.extensionId}=${logLevel}` : logLevel);

			if (withEvaluator) {
				const runnerPath = path.join(extensionPath, 'tests', 'e2e', 'runner', 'dist');
				const runnerIndex = path.join(runnerPath, 'index.js');
				if (!existsSync(runnerIndex)) {
					try {
						execSync('pnpm run build:e2e-runner', { cwd: extensionPath, stdio: 'pipe' });
					} catch (e) {
						// Runner not available — continue without evaluator
						sessionConfig.withEvaluator = false;
					}
				}
				if (sessionConfig.withEvaluator) {
					launchArgs.push(`--extensionTestsPath=${runnerPath}`);
				}
			}
			launchArgs.push(workspace);
			if (process.platform === 'darwin') {
				// KEEP: Playwright adds these only for its bundled Electron; without them a covered window stops rendering
				// KEEP: after the workspace, so VS Code's argv parser can't take the path as a bare switch's value
				launchArgs.push(
					'--disable-backgrounding-occluded-windows',
					'--disable-renderer-backgrounding',
					'--disable-background-timer-throttling',
				);
			}

			const display = ensureDisplay(args.screen_resolution);

			const displayEnv = (process.env.VSCODE_INSPECTOR_DISPLAY ?? '').trim().toLowerCase();
			const displayIndex = /^[1-9]\d*$/.test(displayEnv) ? Number(displayEnv) : undefined;
			const placeWindow = process.platform === 'darwin' && displayEnv !== 'cursor';
			const previousFrontPid = placeWindow ? getFrontmostAppPid() : undefined;

			electronApp = await _electron.launch({
				executablePath: vscodePath,
				args: launchArgs,
				env: {
					...process.env,
					ELECTRON_RUN_AS_NODE: undefined,
					...(display ? { DISPLAY: display } : {}),
				},
			});

			// Detect crash
			electronApp.on('close', () => {
				if (state === 'ready') {
					state = 'idle';
					electronApp = null;
					page = null;
					evaluateFn = null;
					originalWindowSize = null;
					consoleBuffer = [];
				}
			});

			page = await electronApp.firstWindow();

			let windowNote;
			if (placeWindow) {
				try {
					windowNote = await electronApp.evaluate(
						({ BrowserWindow, screen }, { index }) => {
							const win = BrowserWindow.getAllWindows()[0];
							const displays = screen.getAllDisplays();
							if (!win) return 'Window: not moved (no window)';
							if (displays.length < 2) return 'Window: not moved (single display)';

							let target;
							if (index != null && index <= displays.length) {
								target = [...displays].sort((a, b) => a.bounds.x - b.bounds.x)[index - 1];
							} else {
								const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
								const area = d => d.workArea.width * d.workArea.height;
								target = displays
									.filter(d => d.id !== cursorDisplay.id)
									.sort((a, b) => area(b) - area(a))[0];
							}
							if (!target) return 'Window: not moved (no target display)';

							const wa = target.workArea;
							const current = win.getBounds();
							const width = Math.min(current.width, wa.width);
							const height = Math.min(current.height, wa.height);
							win.setBounds({
								x: Math.round(wa.x + (wa.width - width) / 2),
								y: Math.round(wa.y + (wa.height - height) / 2),
								width: width,
								height: height,
							});
							return `Window: placed on display ${target.id} (unfocused)`;
						},
						{ index: displayIndex },
					);

					if (previousFrontPid != null && previousFrontPid !== electronApp.process().pid) {
						activateAppByPid(previousFrontPid);
					}
				} catch (e) {
					windowNote = `Window: placement failed (${e instanceof Error ? e.message : String(e)})`;
				}
			}

			// Snapshot the launch window content size so cleanup() can restore it after any resize_window calls
			try {
				const win = await electronApp.browserWindow(page);
				const [width, height] = await win.evaluate(w => w.getContentSize());
				originalWindowSize = { width, height };
			} catch {
				originalWindowSize = null;
			}

			// Capture console messages and errors from all frames (including webviews)
			consoleBuffer = [];
			attachConsoleListeners(page);

			// Connect evaluator
			if (sessionConfig.withEvaluator) {
				try {
					const evaluator = await connectEvaluator(electronApp);
					evaluateFn = evaluator.evaluate.bind(evaluator);
				} catch (e) {
					// Evaluator failed — continue without it
					evaluateFn = null;
					sessionConfig.withEvaluator = false;
				}
			}

			// Wait for extension activation
			await page.waitForTimeout(activationWait);

			state = 'ready';
			launchTime = Date.now();

			const parts = [`VS Code launched (${vscodePath}).`];
			parts.push(`Workspace: ${workspace}`);
			parts.push(`Extension: ${extensionPath}`);
			if (windowNote) parts.push(windowNote);
			if (evaluateFn) parts.push('Evaluator bridge: connected');
			else
				parts.push('Evaluator bridge: not available (use with_evaluator: true and ensure E2E runner is built)');

			// Run any post-activation commands (e.g. open a view) so callers don't need a separate
			// execute_command round-trip + manual wait on every launch. Best-effort: a failing command
			// doesn't fail the launch.
			// Always close the Chat / secondary side bar first — it auto-opens, is never the inspected
			// extension, and eats the right third of the window. (The activity bar is left alone — it's a
			// thin strip; the primary side bar + panel are task-dependent, so callers hide those via `commands`.)
			const launchCommands = ['workbench.action.closeAuxiliaryBar', ...(args.commands ?? [])];
			if (launchCommands.length) {
				if (evaluateFn) {
					const ran = [];
					for (const cmd of launchCommands) {
						try {
							await evaluateFn((vscode, c) => vscode.commands.executeCommand(c), cmd);
							ran.push(cmd);
							await page.waitForTimeout(500);
						} catch (e) {
							parts.push(`Command "${cmd}" failed: ${e.message}`);
						}
					}
					if (ran.length) parts.push(`Ran commands: ${ran.join(', ')}`);
				} else {
					parts.push('Commands skipped: evaluator bridge not available');
				}
			}

			if (localExtensions.length) {
				parts.push(`Extensions: ${localExtensions.map(e => `${e.id}@${e.version}`).join(', ')}`);
			}

			if (settings['workbench.colorTheme'] != null) {
				parts.push(
					await ensureColorTheme(
						settings['workbench.colorTheme'],
						path.join(settingsDir, 'settings.json'),
						localExtensions,
					),
				);
			}

			if (sessionDir != null) parts.push(`Session: "${args.session}" (persisted at ${sessionDir})`);

			if (args.account != null) {
				if (evaluateFn) {
					try {
						const payload = { ...accountPlans[args.account], dismissOnboarding: true };
						await applyAccountPlan(payload);
						if (args.account !== 'none') lastAccount = { plan: args.account, payload: payload };
						parts.push(`Account: ${formatAccountStatus(await readAccountStatus())}`);
					} catch (e) {
						parts.push(`Account simulation failed: ${e.message}`);
					}
				} else {
					parts.push('Account simulation skipped: evaluator bridge not available');
				}
			} else if (sessionDir != null) {
				// A persisted session may already hold a signed-in account — say so, since that's the
				// reason to use one.
				parts.push(`Account: ${formatAccountStatus(await readAccountStatus())}`);
			}

			return textResult(parts.join('\n'));
		} catch (e) {
			await cleanup();
			return errorResult(`Launch failed: ${e.message}`);
		}
	},
);

// --- teardown ----------------------------------------------------------------
server.tool('teardown', 'Close the VS Code instance and clean up.', async () => {
	if (state === 'idle') {
		return textResult('No VS Code instance running.');
	}
	await cleanup();
	return textResult('VS Code closed and temp files cleaned up.');
});

// --- get_status --------------------------------------------------------------
server.tool('get_status', 'Get the current session state.', async () => {
	if (state === 'idle') {
		return textResult(JSON.stringify({ state: 'idle', running: false }, null, 2));
	}
	const info = {
		state,
		running: state === 'ready',
		uptime_ms: launchTime ? Date.now() - launchTime : 0,
		extension_path: sessionConfig.extensionPath,
		extension_id: sessionConfig.extensionId ?? '(not set)',
		evaluator: !!evaluateFn,
		session: sessionConfig.session ?? '(throwaway)',
		account: formatAccountStatus(await readAccountStatus()),
	};
	return textResult(JSON.stringify(info, null, 2));
});

// --- screenshot --------------------------------------------------------------
server.tool(
	'screenshot',
	`Capture a screenshot of the VS Code window or a specific webview. Returns an inline image, downscaled to ${DEFAULT_SCREENSHOT_DIMENSION}px longest side and ${DEFAULT_SCREENSHOT_FORMAT}-compressed by default (image cost scales with resolution). Prefer target:"webview" for a scoped shot, or aria_snapshot/evaluate_in_webview for text/geometry when you don't need pixels. For docs/release-note images: crop with selector and/or clip, draw highlights, and write a full-resolution PNG with save_path. Coordinates (clip, highlight rects, park_mouse) are CSS px relative to the crop origin: the selector's element box if selector is set, else the matched webview's box (target:"webview"), else the window's top-left.`,
	{
		target: z.enum(['full', 'webview']).optional().describe('What to capture (default: full)'),
		webview_title: z.string().optional().describe('Title of the webview to capture (for target: webview)'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
		scale: z
			.enum(['css', 'device'])
			.optional()
			.describe(
				'Screenshot scale — "device" for full DPI, "css" for CSS pixels (default: device). With save_path, the saved PNG stays device scale and "css" applies only to the inline preview.',
			),
		max_dimension: z
			.number()
			.int()
			.optional()
			.describe(
				`Longest-side pixel cap; image tokens scale with resolution (default ${DEFAULT_SCREENSHOT_DIMENSION}, hard max ${MAX_SCREENSHOT_DIMENSION}). Raise toward the max only when you need fine pixel detail.`,
			),
		format: z
			.enum(['webp', 'jpeg', 'png'])
			.optional()
			.describe(`Output format (default ${DEFAULT_SCREENSHOT_FORMAT}). Use png only for pixel-exact needs.`),
		quality: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe(
				`Compression quality 1-100 for webp/jpeg (default ${DEFAULT_SCREENSHOT_QUALITY}); ignored for png.`,
			),
		selector: z
			.string()
			.optional()
			.describe(
				'CSS selector to crop to (first match). Resolved inside the targeted webview when target:"webview" with a webview match arg, else in the workbench. Its box becomes the crop origin.',
			),
		clip: z
			.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
			.optional()
			.describe(
				'Crop rectangle in CSS px relative to the crop origin. With selector, use it to pad or trim around the element (negative x/y pads). Clamped to the window, or to the webview with target "webview".',
			),
		save_path: z
			.string()
			.optional()
			.describe(
				'Write the final image to this .png path (absolute recommended; relative resolves against the server cwd) at device scale with no downscale; parent dirs are created. The inline preview still follows max_dimension/format/quality.',
			),
		highlights: z
			.array(
				z.object({
					selector: z.string().optional(),
					x: z.number().optional(),
					y: z.number().optional(),
					width: z.number().positive().optional(),
					height: z.number().positive().optional(),
					padding: z.number().min(0).optional(),
				}),
			)
			.optional()
			.describe(
				`Boxes drawn onto the captured image (never into the DOM): each is a selector (resolved like selector) or an x/y/width/height rect relative to the crop origin, grown by padding (default ${defaultHighlightPadding} CSS px). A stroke that would cross the image edge is pulled inside and reported.`,
			),
		highlight_color: z
			.string()
			.optional()
			.describe(`Highlight stroke and glow color (default ${defaultHighlightColor})`),
		clean: z
			.boolean()
			.optional()
			.describe(
				'Blur the focused element in every frame (incl. shadow roots) before capture, to drop focus rings and open dropdowns.',
			),
		park_mouse: z
			.object({ x: z.number(), y: z.number() })
			.optional()
			.describe(
				'Move the mouse here (relative to the crop origin) before capture so hover states/tooltips go away. Park inside empty webview space: moving outside a webview does not clear hovers within it.',
			),
	},
	async args => {
		requireReady();
		const screenshotOpts = { fullPage: true };
		if (args.scale) screenshotOpts.scale = args.scale;
		const encodeOpts = { maxDimension: args.max_dimension, format: args.format, quality: args.quality };
		if (wantsComposedScreenshot(args)) {
			try {
				return await captureComposedScreenshot(args, encodeOpts);
			} catch (e) {
				return errorResult(`Screenshot failed: ${e.message}`);
			}
		}
		try {
			if (args.target === 'webview' && (args.webview_title || args.webview_url || args.webview_index != null)) {
				// Try to find and screenshot just the webview
				const result = await findWebviewFrameLocator({
					title: args.webview_title,
					url: args.webview_url,
					index: args.webview_index,
					extensionId: sessionConfig.extensionId,
				});
				if (result) {
					// Screenshot the outer frame's element (contains the full webview)
					try {
						const frameElement = await result.outerFrame.frameElement();
						const opts = {};
						if (args.scale) opts.scale = args.scale;
						const buffer = await frameElement.screenshot(opts);
						return await imageResult(buffer, encodeOpts);
					} catch {
						// Fall back to full page screenshot
					}
				}
			}
			try {
				const buffer = await page.screenshot(screenshotOpts);
				return await imageResult(buffer, encodeOpts);
			} catch (screenshotErr) {
				// Page may be stale after a reload — try re-acquiring.
				// The stale `page` still has our console/pageerror listeners attached
				// (and Playwright may keep it alive internally); re-attach to the new
				// page so console capture keeps working after recovery.
				if (electronApp) {
					try {
						const windows = electronApp.windows();
						if (windows.length > 0) {
							page = windows[0];
							attachConsoleListeners(page);
							const buffer = await page.screenshot({ fullPage: true });
							return await imageResult(buffer, encodeOpts);
						}
					} catch {}
					// Try firstWindow as last resort
					try {
						page = await electronApp.firstWindow();
						attachConsoleListeners(page);
						const buffer = await page.screenshot({ fullPage: true });
						return await imageResult(buffer, encodeOpts);
					} catch {}
				}
				throw new Error(`Screenshot failed after recovery attempts: ${screenshotErr.message}`);
			}
		} catch (e) {
			return errorResult(`Screenshot failed: ${e.message}`);
		}
	},
);

// --- execute_command ---------------------------------------------------------
server.tool(
	'execute_command',
	'Execute a VS Code command by ID (e.g. "gitlens.showGraphView", "workbench.action.openSettings").',
	{
		command: z.string().describe('VS Code command ID'),
		args: z.array(z.unknown()).optional().describe('Command arguments'),
		wait_ms: z.number().optional().describe('Milliseconds to wait after execution (default: 1000)'),
	},
	async ({ command, args: cmdArgs, wait_ms }) => {
		requireReady();
		try {
			const waitTime = wait_ms ?? 1000;
			if (evaluateFn) {
				const result = await evaluateFn(
					(vscode, cmd, ...a) => vscode.commands.executeCommand(cmd, ...a),
					command,
					...(cmdArgs ?? []),
				);
				await page.waitForTimeout(waitTime);
				return textResult(
					`Command "${command}" executed.${result !== undefined ? ` Result: ${JSON.stringify(result)}` : ''}`,
				);
			} else {
				// Fallback: command palette
				const mod = process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P';
				await page.keyboard.press(mod);
				await page.waitForTimeout(400);
				await page.keyboard.type(command, { delay: 20 });
				await page.waitForTimeout(800);
				await page.keyboard.press('Enter');
				await page.waitForTimeout(waitTime);
				return textResult(`Command "${command}" executed via command palette.`);
			}
		} catch (e) {
			return errorResult(`Command failed: ${e.message}`);
		}
	},
);

// --- set_account -------------------------------------------------------------
server.tool(
	'set_account',
	'Simulate a GitKraken subscription so Pro-gated features (Commit Graph beyond local repos, Launchpad, Worktrees, Composer, AI, Drafts, Workspaces) are usable. Without this a session is Community and those surfaces render their paywall — which looks like a broken bundle. Re-applied automatically after rebuild_and_reload. Use "none" to end simulation and fall back to the session\'s real subscription. For a real account instead of a simulated one, see the sign_in tool.',
	{
		plan: z
			.enum(accountPlanNames)
			.describe(
				'Subscription to simulate. "pro"/"advanced"/"business"/"enterprise"/"student" are active paid plans; "trial"/"trial-advanced"/"trial-student" are active trials; "trial-expired", "trial-reactivatable", "paid-expired", "verification-required" and "community" are the locked-out states; "none" ends simulation.',
			),
		reactivated: z
			.boolean()
			.optional()
			.describe('For the trial plans: simulate a reactivated trial rather than a fresh one.'),
		feature_preview_status: z
			.enum(['eligible', 'active', 'expired'])
			.optional()
			.describe(
				'For plan "community": the signed-out Commit Graph preview state — "eligible" (not started; auto-starts on a private repo), "active", or "expired" (default: "active").',
			),
		feature_preview_seconds: z
			.number()
			.int()
			.optional()
			.describe('For plan "community": how long an active preview has left (default: 60).'),
		dismiss_onboarding: z
			.boolean()
			.optional()
			.describe(
				'Pre-dismiss every onboarding tour/banner (default: true). They are full-screen overlays that intercept clicks during automation.',
			),
	},
	async args => {
		requireReady();

		const base = accountPlans[args.plan];
		if (args.reactivated && !reactivatablePlans.includes(args.plan)) {
			return errorResult(`"reactivated" only applies to ${reactivatablePlans.join(', ')} — not "${args.plan}".`);
		}

		const previewing = args.feature_preview_status != null || args.feature_preview_seconds != null;
		if (previewing && args.plan !== 'community') {
			return errorResult(`"feature_preview_*" only applies to plan "community" — not "${args.plan}".`);
		}

		const payload = { ...base };
		if (args.plan !== 'none') {
			payload.dismissOnboarding = args.dismiss_onboarding ?? true;
			if (args.reactivated) payload.reactivatedTrial = true;
			if (previewing) {
				payload.featurePreviews = {
					status: args.feature_preview_status ?? 'active',
					durationSeconds: args.feature_preview_seconds ?? 60,
				};
			}
		}

		try {
			requireEvaluator('set_account');

			// The command returns true when a simulation started, false when it stopped//was refused —
			// report that verdict rather than assuming the call took effect.
			const started = await applyAccountPlan(payload);
			lastAccount = args.plan === 'none' ? null : { plan: args.plan, payload: payload };

			if (args.plan === 'none') {
				return textResult(`Simulation ended. Account: ${formatAccountStatus(await readAccountStatus())}`);
			}
			if (started !== true) {
				return errorResult(
					`Simulating "${args.plan}" was refused (the command returned ${JSON.stringify(started)}). Is this a DEBUG build?`,
				);
			}
			return textResult(`Simulating "${args.plan}". Account: ${formatAccountStatus(await readAccountStatus())}`);
		} catch (e) {
			return errorResult(`set_account failed: ${e.message}`);
		}
	},
);

// --- sign_in -----------------------------------------------------------------
server.tool(
	'sign_in',
	'Sign in to a REAL GitKraken account, for testing against real entitlements and organizations rather than a simulated plan. Requires a named (persisted) session — launch with `session` — so the sign-in carries across later runs; it only has to be done once per session name. This is human-in-the-loop and needs a visible window: it opens a browser, and because the vscode:// callback resolves against the default user-data-dir it will usually land in the user\'s main VS Code, leaving GitLens\' "paste the authorization code" input box as the way to finish. Ask the user to complete it, then wait.',
	{
		timeout_ms: z
			.number()
			.int()
			.optional()
			.describe(
				"How long to wait for sign-in to complete (default: 120000, matching GitLens' own login window).",
			),
	},
	async args => {
		requireReady();

		if (sessionDir == null) {
			return errorResult(
				'sign_in needs a persisted session, otherwise the account is discarded on teardown. Relaunch with `session: "<name>"`.',
			);
		}

		try {
			requireEvaluator('sign_in');

			const before = await readAccountStatus();
			if (before?.signedIn) {
				return textResult(`Already signed in. Account: ${formatAccountStatus(before)}`);
			}

			// An active simulation overrides the session, which would mask the result.
			if (before?.simulating != null) {
				await applyAccountPlan({ state: null });
				lastAccount = null;
			}

			// Don't await — the command only resolves once the user finishes, and we want to poll.
			void evaluateFn(vscode => vscode.commands.executeCommand('gitlens.plus.login')).catch(() => {});

			const timeout = args.timeout_ms ?? 120000;
			const deadline = Date.now() + timeout;
			while (Date.now() < deadline) {
				await page.waitForTimeout(2000);
				const status = await readAccountStatus();
				if (status?.signedIn) {
					return textResult(`Signed in. Account: ${formatAccountStatus(status)}`);
				}
			}

			return errorResult(
				`Sign-in did not complete within ${timeout}ms. GitLens' own login window has closed by now — re-run sign_in to try again.`,
			);
		} catch (e) {
			return errorResult(`sign_in failed: ${e.message}`);
		}
	},
);

// --- click -------------------------------------------------------------------
server.tool(
	'click',
	'Click an element by CSS selector. Can search within webview iframes.',
	{
		selector: z.string().describe('CSS selector for the element to click'),
		in_webview: z
			.boolean()
			.optional()
			.describe('Search within webview iframes (default: false). Implied by webview_title/url/index.'),
		webview_title: z.string().optional().describe('Specific webview to search in (implies in_webview)'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
	},
	async args => {
		requireReady();
		const targetingWebview = args.webview_title || args.webview_url || args.webview_index != null;
		try {
			if (args.in_webview || targetingWebview) {
				if (targetingWebview) {
					const result = await findWebviewFrameLocator({
						title: args.webview_title,
						url: args.webview_url,
						index: args.webview_index,
						extensionId: sessionConfig.extensionId,
					});
					if (result) {
						await result.frameLocator.locator(args.selector).first().click({ timeout: 3000 });
						const label = args.webview_title ?? args.webview_url ?? `index=${args.webview_index}`;
						return textResult(`Clicked "${args.selector}" in webview "${label}".`);
					}
				}
				// Search all frames
				const results = await queryAllFrames(page, args.selector, 'click');
				if (results.length === 0)
					return errorResult(`No element matching "${args.selector}" found in any frame.`);
				return textResult(`Clicked "${args.selector}" (in ${results[0].frame}).`);
			}
			await page.locator(args.selector).first().click({ timeout: 3000 });
			return textResult(`Clicked "${args.selector}".`);
		} catch (e) {
			return errorResult(`Click failed: ${e.message}`);
		}
	},
);

// --- type_text ---------------------------------------------------------------
server.tool(
	'type_text',
	'Type text into an input element or the currently focused element.',
	{
		text: z.string().describe('Text to type'),
		selector: z.string().optional().describe('CSS selector to focus before typing'),
		in_webview: z.boolean().optional().describe('Search within webview iframes'),
		press_enter: z.boolean().optional().describe('Press Enter after typing (default: false)'),
	},
	async args => {
		requireReady();
		try {
			if (args.selector) {
				if (args.in_webview) {
					const results = await queryAllFrames(page, args.selector, 'click');
					if (results.length === 0)
						return errorResult(`No element matching "${args.selector}" found in any frame.`);
				} else {
					await page.locator(args.selector).first().click({ timeout: 3000 });
				}
			}
			await page.keyboard.type(args.text, { delay: 20 });
			if (args.press_enter) {
				await page.keyboard.press('Enter');
			}
			return textResult(`Typed "${args.text}"${args.press_enter ? ' + Enter' : ''}.`);
		} catch (e) {
			return errorResult(`Type failed: ${e.message}`);
		}
	},
);

// --- press_key ---------------------------------------------------------------
server.tool(
	'press_key',
	'Press a keyboard shortcut (e.g. "Control+Shift+P", "Escape", "Enter", "F5").',
	{
		key: z.string().describe('Key combination to press'),
	},
	async args => {
		requireReady();
		try {
			await page.keyboard.press(args.key);
			return textResult(`Pressed "${args.key}".`);
		} catch (e) {
			return errorResult(`Key press failed: ${e.message}`);
		}
	},
);

// --- inspect_dom -------------------------------------------------------------
server.tool(
	'inspect_dom',
	'Query DOM elements by CSS selector. Returns text content, HTML, or attributes.',
	{
		selector: z.string().describe('CSS selector to query'),
		in_webview: z.boolean().optional().describe('Search within webview iframes (default: false)'),
		webview_title: z.string().optional().describe('Specific webview to search in'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
		property: z
			.enum(['textContent', 'innerHTML', 'outerHTML', 'attributes', 'shadowDOM'])
			.optional()
			.describe(
				'What to return (default: textContent). "shadowDOM" recursively serializes shadow roots for Lit/web components.',
			),
		max_results: z.number().optional().describe('Maximum number of results (default: 10)'),
	},
	async args => {
		requireReady();
		const prop = args.property ?? 'textContent';
		const maxResults = args.max_results ?? 10;
		const targetingWebview = args.webview_title || args.webview_url || args.webview_index != null;

		try {
			if (args.in_webview || targetingWebview) {
				// Search in webview frames
				if (targetingWebview) {
					const result = await findWebviewFrameLocator({
						title: args.webview_title,
						url: args.webview_url,
						index: args.webview_index,
						extensionId: sessionConfig.extensionId,
					});
					const label = args.webview_title ?? args.webview_url ?? `index=${args.webview_index}`;
					if (result) {
						const results = await extractFromLocator(
							result.frameLocator.locator(args.selector),
							prop,
							maxResults,
						);
						return textResult(
							results.length > 0
								? results.map((r, i) => `[${i}] ${r}`).join('\n')
								: `No elements matching "${args.selector}" in webview "${label}".`,
						);
					}
					return errorResult(`Webview "${label}" not found.`);
				}
				// Search all frames
				const webviews = getWebviewFrameLocators(page);
				const allResults = [];
				let foundCount = 0;

				for (const { frameLocator, outerFrame, url } of webviews) {
					if (foundCount >= maxResults) break;
					try {
						const title = await outerFrame.title().catch(() => url.substring(0, 80));
						const extracted = await extractFromLocator(
							frameLocator.locator(args.selector),
							prop,
							maxResults - foundCount,
						);
						for (const text of extracted) {
							allResults.push(`--- ${title} ---\n${text}`);
							foundCount++;
						}
					} catch {}
				}

				if (allResults.length === 0)
					return textResult(`No elements matching "${args.selector}" in any webview frame.`);
				return textResult(allResults.map((r, i) => `[${i}] ${r}`).join('\n\n'));
			}

			const results = await extractFromLocator(page.locator(args.selector), prop, maxResults);
			return textResult(
				results.length > 0
					? results.map((r, i) => `[${i}] ${r}`).join('\n')
					: `No elements matching "${args.selector}".`,
			);
		} catch (e) {
			return errorResult(`Inspect failed: ${e.message}`);
		}
	},
);

async function extractFromLocator(locator, prop, maxResults) {
	const count = Math.min(await locator.count(), maxResults);
	const results = [];
	for (let i = 0; i < count; i++) {
		try {
			const el = locator.nth(i);
			let value;
			switch (prop) {
				case 'textContent':
					value = await el.textContent({ timeout: 1000 }).catch(() => null);
					if (value) value = value.trim();
					break;
				case 'innerHTML':
					value = await el.evaluate(e => e.innerHTML, null, { timeout: 1000 }).catch(() => null);
					break;
				case 'outerHTML':
					value = await el.evaluate(e => e.outerHTML, null, { timeout: 1000 }).catch(() => null);
					break;
				case 'attributes':
					value = await el
						.evaluate(
							e => JSON.stringify(Object.fromEntries([...e.attributes].map(a => [a.name, a.value]))),
							null,
							{ timeout: 1000 },
						)
						.catch(() => null);
					break;
				case 'shadowDOM':
					value = await el
						.evaluate(
							e => {
								function serialize(node, depth, maxDepth) {
									if (depth > maxDepth) return '  '.repeat(depth) + '...\n';
									const indent = '  '.repeat(depth);
									let out = '';
									if (node.nodeType === 3) {
										const t = node.textContent.trim();
										if (t) out += indent + t.substring(0, 200) + '\n';
										return out;
									}
									if (node.nodeType !== 1) return '';
									const tag = node.tagName.toLowerCase();
									const attrs = [...node.attributes]
										.filter(a => a.name !== 'class' || a.value.length < 100)
										.map(a => `${a.name}="${a.value}"`)
										.join(' ');
									const attrStr = attrs ? ' ' + attrs : '';
									const children = [];
									if (node.shadowRoot) {
										children.push(
											...Array.from(node.shadowRoot.childNodes).map(c =>
												serialize(c, depth + 1, maxDepth),
											),
										);
									}
									children.push(
										...Array.from(node.childNodes).map(c => serialize(c, depth + 1, maxDepth)),
									);
									const content = children.join('');
									if (!content.trim()) {
										return `${indent}<${tag}${attrStr} />\n`;
									}
									return `${indent}<${tag}${attrStr}>\n${content}${indent}</${tag}>\n`;
								}
								return serialize(e, 0, 10);
							},
							null,
							{ timeout: 5000 },
						)
						.catch(() => null);
					break;
			}
			if (value) results.push(value);
		} catch {}
	}
	return results;
}

// --- aria_snapshot -----------------------------------------------------------
server.tool(
	'aria_snapshot',
	'Get the accessibility tree as YAML. Useful for understanding the UI structure without screenshots. Supports webview iframes.',
	{
		selector: z.string().optional().describe('CSS selector for subtree (default: body)'),
		in_webview: z.boolean().optional().describe('Capture snapshot inside webview iframes (default: false)'),
		webview_title: z.string().optional().describe('Specific webview to capture snapshot from'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
	},
	async args => {
		requireReady();
		const sel = args.selector ?? 'body';
		const targetingWebview = args.webview_title || args.webview_url || args.webview_index != null;
		try {
			if (targetingWebview) {
				const result = await findWebviewFrameLocator({
					title: args.webview_title,
					url: args.webview_url,
					index: args.webview_index,
					extensionId: sessionConfig.extensionId,
				});
				const label = args.webview_title ?? args.webview_url ?? `index=${args.webview_index}`;
				if (!result) return errorResult(`Webview "${label}" not found.`);
				const snapshot = await result.frameLocator.locator(sel).first().ariaSnapshot({ timeout: 5000 });
				return textResult(snapshot);
			}
			if (args.in_webview) {
				const webviews = getWebviewFrameLocators(page);
				if (webviews.length === 0) return textResult('No webviews found.');
				const parts = [];
				for (const { frameLocator, outerFrame, url } of webviews) {
					try {
						const title = await outerFrame.title().catch(() => url.substring(0, 80));
						const snapshot = await frameLocator.locator(sel).first().ariaSnapshot({ timeout: 5000 });
						parts.push(`--- ${title} ---\n${snapshot}`);
					} catch {
						// Skip webviews that fail (may be loading or empty)
					}
				}
				return textResult(parts.length > 0 ? parts.join('\n\n') : 'No webview content found.');
			}
			const snapshot = await page.locator(sel).first().ariaSnapshot({ timeout: 5000 });
			return textResult(snapshot);
		} catch (e) {
			return errorResult(`Aria snapshot failed: ${e.message}`);
		}
	},
);

// --- list_webviews -----------------------------------------------------------
server.tool(
	'list_webviews',
	'List all open webviews with their index, id, title, URL, dimensions, content status, and `root` (the GitLens app element, e.g. gl-commit-details-app). To target a specific view, pass a substring of its `root` as `webview_url` (e.g. "commitDetails") — frame index/uuid are unstable, but the root app element is the stable identity.',
	{},
	async () => {
		requireReady();
		try {
			const webviews = getWebviewFrameLocators(page);
			if (webviews.length === 0) return textResult('No webviews found.');

			const results = [];
			for (const { frameLocator, outerFrame, url } of webviews) {
				const entry = { index: results.length, url: url.substring(0, 120) };
				try {
					entry.title = await outerFrame.title().catch(() => '(unknown)');
				} catch {
					entry.title = '(unknown)';
				}
				// Parse identifying query params from URL
				try {
					const u = new URL(url);
					entry.id = u.searchParams.get('id') ?? undefined;
					entry.extensionId = u.searchParams.get('extensionId') ?? undefined;
					entry.purpose = u.searchParams.get('purpose') ?? undefined;
				} catch {}
				// Get dimensions
				try {
					const el = await outerFrame.frameElement();
					const box = await el.boundingBox();
					if (box)
						entry.dimensions = {
							width: Math.round(box.width),
							height: Math.round(box.height),
							x: Math.round(box.x),
							y: Math.round(box.y),
						};
				} catch {}
				// Check if content is loaded
				try {
					const text = await frameLocator
						.locator('body')
						.textContent({ timeout: 500 })
						.catch(() => '');
					entry.hasContent = !!(text && text.trim().length > 0);
				} catch {
					entry.hasContent = false;
				}
				// GitLens root app element (e.g. gl-commit-details-app) — the stable way to identify a
				// view. Target it with `webview_url` (substring of the root tag) on any webview tool.
				entry.root = await detectWebviewRoot(frameLocator);
				results.push(entry);
			}
			return textResult(JSON.stringify(results, null, 2));
		} catch (e) {
			return errorResult(`List webviews failed: ${e.message}`);
		}
	},
);

// --- evaluate ----------------------------------------------------------------
server.tool(
	'evaluate',
	'Run a JavaScript expression in the VS Code extension host (Node.js) with the vscode API in scope. No DOM access — use evaluate_in_webview for webview DOM. Requires the evaluator bridge (with_evaluator: true on launch).',
	{
		expression: z.string().describe('JS expression to evaluate (e.g. "vscode.env.machineId")'),
	},
	async args => {
		requireReady();
		if (!evaluateFn) {
			return errorResult(
				'Evaluator bridge not connected. Relaunch with with_evaluator: true and ensure the E2E runner is built.',
			);
		}
		try {
			const fn = new Function('vscode', `return (${args.expression})`);
			const result = await evaluateFn(fn);
			return evaluateResult(result);
		} catch (e) {
			return errorResult(`Evaluate failed: ${e.message}`);
		}
	},
);

// --- evaluate_in_webview -----------------------------------------------------
server.tool(
	'evaluate_in_webview',
	'Run JavaScript in the webview renderer context (browser/DOM). Access document, shadow DOM, Lit component state, computed styles, scroll positions. Does NOT have vscode API — use "evaluate" for that. With multiple webviews open, target a specific one with `webview_url` (e.g. "commitDetails") or `webview_index` from list_webviews.',
	{
		expression: z
			.string()
			.describe(
				'JS expression to evaluate in the webview (e.g. "document.title", "document.querySelector(\'gl-home-app\').shadowRoot.innerHTML")',
			),
		webview_title: z.string().optional().describe('Webview to evaluate in (default: first found)'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
	},
	async args => {
		requireReady();
		const targetingWebview = args.webview_title || args.webview_url || args.webview_index != null;
		try {
			const result = await findWebviewFrameLocator({
				title: args.webview_title,
				url: args.webview_url,
				index: args.webview_index,
				extensionId: sessionConfig.extensionId,
			});
			if (!result) {
				const label =
					args.webview_title ??
					args.webview_url ??
					(args.webview_index != null ? `index=${args.webview_index}` : null);
				return errorResult(
					targetingWebview
						? `Webview "${label}" not found. Use "list_webviews" to see available webviews.`
						: 'No webviews found. Open a webview first.',
				);
			}
			const value = await result.frameLocator.locator('body').evaluate(
				(body, expr) => {
					const fn = new Function(`return (${expr})`); // oxlint-disable-line no-new-func -- intentional: inspector tool for local dev
					return fn();
				},
				args.expression,
				{ timeout: 5000 },
			);
			return evaluateResult(value);
		} catch (e) {
			return errorResult(`Evaluate in webview failed: ${e.message}`);
		}
	},
);

// --- wait_for_webview --------------------------------------------------------
server.tool(
	'wait_for_webview',
	'Wait for a webview to be loaded and rendered. Checks for the removal of the "preload" CSS class (Lit hydration signal) or non-empty body content as fallback. With multiple webviews open, target a specific one with `webview_url` (e.g. "commitDetails") or `webview_index` from list_webviews.',
	{
		webview_title: z.string().optional().describe('Title of the webview to wait for (default: any webview)'),
		webview_url: z
			.string()
			.optional()
			.describe(
				'Substring match against webview URL (e.g. "commitDetails", "graph"). Use when titles are empty or ambiguous. Matches against the id/purpose/extensionId query params in vscode-webview:// URLs.',
			),
		webview_index: z
			.number()
			.int()
			.optional()
			.describe(
				'0-based index into list_webviews output. Deterministic fallback when title and url matching are insufficient.',
			),
		selector: z.string().optional().describe('CSS selector to wait for inside the webview'),
		timeout_ms: z.number().optional().describe('Maximum wait time in ms (default: 10000)'),
	},
	async args => {
		requireReady();
		const timeout = args.timeout_ms ?? 10000;
		const startTime = Date.now();

		while (Date.now() - startTime < timeout) {
			const result = await findWebviewFrameLocator({
				title: args.webview_title,
				url: args.webview_url,
				index: args.webview_index,
				extensionId: sessionConfig.extensionId,
			});
			if (result) {
				try {
					if (args.selector) {
						// Wait for a specific selector to be present
						const count = await result.frameLocator
							.locator(args.selector)
							.count()
							.catch(() => 0);
						if (count > 0) {
							return textResult(
								`Webview ready (${Date.now() - startTime}ms). Selector "${args.selector}" found.`,
							);
						}
					} else {
						// Check for preload class removal (Lit hydration complete signal)
						const isReady = await result.frameLocator
							.locator('body')
							.evaluate(
								body => !body.classList.contains('preload') && body.textContent.trim().length > 0,
								null,
								{ timeout: 1000 },
							)
							.catch(() => false);
						if (isReady) {
							return textResult(`Webview ready (${Date.now() - startTime}ms).`);
						}
					}
				} catch {
					// Not ready yet
				}
			}
			await page.waitForTimeout(500);
		}

		const target = args.webview_title
			? ` Title: "${args.webview_title}".`
			: args.webview_url
				? ` URL match: "${args.webview_url}".`
				: args.webview_index != null
					? ` Index: ${args.webview_index}.`
					: '';
		return errorResult(
			`Webview not ready after ${timeout}ms.${target} Use "list_webviews" to check available webviews.`,
		);
	},
);

// --- read_logs ---------------------------------------------------------------
server.tool(
	'read_logs',
	'Search VS Code extension output logs for a pattern. The search key is `pattern` (a plain substring), NOT `filter` — an unknown key is ignored and you get the noisy default. Always pass a narrow `pattern`.',
	{
		pattern: z
			.string()
			.optional()
			.describe('Substring to match (default: "GitLens" — matches almost everything, so narrow it)'),
		last_n: z
			.number()
			.optional()
			.describe(
				`Return only the last N matching lines (default: ${DEFAULT_READ_LIMIT}). Pass a larger value for more.`,
			),
	},
	async args => {
		requireReady();
		if (!userDataDir) return errorResult('No user data directory available.');
		try {
			const pattern = args.pattern ?? 'GitLens';
			let logs = await findLogs(userDataDir, pattern);
			const total = logs.length;
			const limit = args.last_n && args.last_n > 0 ? args.last_n : DEFAULT_READ_LIMIT;
			const capped = total > limit;
			if (capped) logs = logs.slice(-limit);
			if (logs.length === 0) return textResult(`No log lines matching "${pattern}".`);
			const header = capped
				? `Showing last ${logs.length} of ${total} matching lines (pass last_n for more):`
				: `Found ${logs.length} matching lines:`;
			return textResult(`${header}\n${logs.map(l => l.substring(0, 500)).join('\n')}`);
		} catch (e) {
			return errorResult(`Log search failed: ${e.message}`);
		}
	},
);

// --- read_console ------------------------------------------------------------
server.tool(
	'read_console',
	'Read browser console messages (log, warn, error) from the VS Code main process. Cross-origin webview messages may not be captured — use evaluate_in_webview to inspect webview state directly.',
	{
		level: z
			.enum(['all', 'error', 'warning', 'log', 'info', 'debug'])
			.optional()
			.describe('Filter by log level (default: all). Prefer "error" to triage failures cheaply.'),
		pattern: z.string().optional().describe('Filter messages containing this text'),
		last_n: z
			.number()
			.optional()
			.describe(
				`Return only the last N messages (default: ${DEFAULT_READ_LIMIT}). Pass a larger value for more.`,
			),
		clear: z
			.boolean()
			.optional()
			.describe(
				'Clear the buffer after reading (default: false). Use as a cheap cursor so the next read only sees new messages.',
			),
	},
	async args => {
		requireReady();
		let entries = [...consoleBuffer];

		// Filter by level
		if (args.level && args.level !== 'all') {
			entries = entries.filter(e => e.type === args.level);
		}
		// Filter by pattern
		if (args.pattern) {
			const pat = args.pattern.toLowerCase();
			entries = entries.filter(e => e.text.toLowerCase().includes(pat));
		}
		// Limit to last N (default cap so an unfiltered read can't dump the whole buffer)
		const matched = entries.length;
		const limit = args.last_n && args.last_n > 0 ? args.last_n : DEFAULT_READ_LIMIT;
		const capped = matched > limit;
		if (capped) entries = entries.slice(-limit);
		// Clear if requested
		if (args.clear) {
			consoleBuffer = [];
		}

		if (entries.length === 0) return textResult('No matching console messages.');
		const lines = entries.map(e => {
			const time = new Date(e.timestamp).toISOString().substring(11, 23);
			const src = e.url ? ` (${e.url.substring(0, 80)})` : '';
			return `[${time}] [${e.type}] ${e.text.substring(0, 500)}${src}`;
		});
		const header = capped
			? `Showing last ${entries.length} of ${matched} messages (pass last_n for more):`
			: `${entries.length} messages:`;
		return textResult(`${header}\n${lines.join('\n')}`);
	},
);

// --- resize_window -----------------------------------------------------------
server.tool(
	'resize_window',
	'Resize the VS Code window content area to the given pixel dimensions. Resizes the actual Electron BrowserWindow via setContentSize — clamped by the host display, no viewport emulation. Use only for explicit responsive-breakpoint testing; for a larger headless render surface, configure launch({ screen_resolution }) instead. The launch window size is auto-restored on teardown.',
	{
		width: z.number().describe('Content area width in pixels'),
		height: z.number().describe('Content area height in pixels'),
	},
	async args => {
		requireReady();
		try {
			const win = await electronApp.browserWindow(page);
			if (originalWindowSize == null) {
				try {
					const [w, h] = await win.evaluate(b => b.getContentSize());
					originalWindowSize = { width: w, height: h };
				} catch {
					// Leave null; restore on teardown becomes a no-op
				}
			}
			await win.evaluate((b, [width, height]) => b.setContentSize(width, height), [args.width, args.height]);
			const [actualW, actualH] = await win.evaluate(b => b.getContentSize());
			const lines = [`Window content size set to ${actualW}x${actualH}.`];
			if (actualW !== args.width || actualH !== args.height) {
				lines.unshift(
					`Note: requested ${args.width}x${args.height} was clamped to ${actualW}x${actualH} by the host display. For a larger render surface in headless runs, relaunch with launch({ screen_resolution: 'WxHx24' }).`,
				);
			}
			return textResult(lines.join('\n'));
		} catch (e) {
			return errorResult(`Resize failed: ${e.message}`);
		}
	},
);

// --- rebuild_and_reload ------------------------------------------------------
server.tool(
	'rebuild_and_reload',
	'Run the build command, then restart the extension host. For webview-only changes, build webviews and use the view refresh command (e.g. gitlens.views.home.refresh) instead of restarting the extension host. NOTE: the evaluator bridge does not survive the restart (it is the --extensionTestsPath entry, which only runs at workbench startup), so evaluate/set_account and other bridge-backed tools stop working afterwards — teardown + launch to get them back.',
	{
		build_command: z
			.string()
			.optional()
			.describe('Build command to run (default: from .vscode-agent.json or "pnpm run build")'),
	},
	async args => {
		requireReady();
		const extensionPath = sessionConfig.extensionPath;
		const agentConfig = loadAgentConfig(extensionPath);
		const buildCommand = args.build_command ?? agentConfig.buildCommand ?? 'pnpm run build';

		try {
			// Run build
			const startTime = Date.now();
			try {
				execSync(buildCommand, {
					cwd: extensionPath,
					encoding: 'utf8',
					stdio: ['pipe', 'pipe', 'pipe'],
					// pnpm run build output routinely exceeds the 1 MB default — bump to
					// 50 MB so the call surfaces real build failures instead of ENOBUFS.
					maxBuffer: 50 * 1024 * 1024,
					timeout: 120000, // 2 minute timeout
				});
			} catch (e) {
				const stderr = e.stderr?.toString() ?? '';
				const stdout = e.stdout?.toString() ?? '';
				return errorResult(`Build failed (exit code ${e.status}):\n${stderr || stdout}`.substring(0, 2000));
			}
			const buildTime = ((Date.now() - startTime) / 1000).toFixed(1);

			// Arm the evaluator reconnect BEFORE restarting, so that if the host ever does re-announce
			// its "VSCodeTestServer listening on ..." line we catch it — attaching after the waits
			// below would sit on a line that had already gone by. (skipCache so we can't latch onto
			// the pre-restart URL.) See the KNOWN LIMITATION note below for why this usually fails.
			let evaluatorError;
			const evaluatorPromise = sessionConfig.withEvaluator
				? connectEvaluator(electronApp, { skipCache: true }).catch(e => {
						evaluatorError = e;
						return null;
					})
				: null;

			// Restart the extension host (not a full window reload).
			// This keeps the Playwright page reference alive while reloading
			// all extensions with the newly-built code. Extension host code
			// changes take effect immediately. For webview-only changes,
			// use the view's refresh command instead (e.g. gitlens.views.home.refresh).
			//
			// KNOWN LIMITATION: the evaluator bridge does not survive this. It lives in the
			// `--extensionTestsPath` entry point, which VS Code invokes once per workbench startup, so
			// the restarted host never re-runs it and never re-announces its (ephemeral) port —
			// reconnect below fails with "Timeout waiting for VSCodeTestServer". `workbench.action.
			// reloadWindow` would re-run it, but under `--extensionTestsPath` the host exit is read as
			// "tests finished" and the whole instance quits ("Process exited"). Until the bridge moves
			// out of extensionTests, teardown + launch is the only way back to a live evaluator.
			if (evaluateFn) {
				try {
					await evaluateFn(vscode =>
						vscode.commands.executeCommand('workbench.extensions.action.restartExtensionHost'),
					);
				} catch {
					// Expected — restart kills the extension host, breaking the HTTP connection
				}
			} else {
				const mod = process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P';
				await page.keyboard.press(mod);
				await page.waitForTimeout(400);
				await page.keyboard.type('Developer: Restart Extension Host', { delay: 20 });
				await page.waitForTimeout(800);
				await page.keyboard.press('Enter');
			}

			// Wait for extension host to restart
			await new Promise(r => setTimeout(r, 3000));

			// Wait for extension to re-activate
			const agentCfg = loadAgentConfig(extensionPath);
			const activationWait = agentCfg.activationWait ?? 5000;
			await new Promise(r => setTimeout(r, activationWait));

			// Reconnect evaluator if it was active (armed above, before the restart)
			if (evaluatorPromise != null) {
				const evaluator = await evaluatorPromise;
				evaluateFn = evaluator != null ? evaluator.evaluate.bind(evaluator) : null;
			}

			const parts = [`Build succeeded (${buildTime}s). Extension host restarted.`];
			if (evaluateFn) parts.push('Evaluator: reconnected');
			else if (sessionConfig.withEvaluator) {
				parts.push(
					`Evaluator: reconnection failed${evaluatorError ? ` — ${evaluatorError.message}` : ''} (some tools may be limited)`,
				);
			}

			// The subscription simulator never persists (`{ store: false }` throughout), so a host
			// restart silently drops it back to Community. Re-apply so a long inspection session
			// doesn't quietly lose its Pro gating mid-run. A real signed-in account is persisted and
			// needs no help here.
			if (lastAccount != null) {
				if (evaluateFn) {
					try {
						await applyAccountPlan(lastAccount.payload);
						parts.push(`Account: re-applied "${lastAccount.plan}"`);
					} catch (e) {
						parts.push(`Account: failed to re-apply "${lastAccount.plan}" (${e.message})`);
					}
				} else {
					parts.push(`Account: could not re-apply "${lastAccount.plan}" (no evaluator bridge)`);
				}
			}

			return textResult(parts.join('\n'));
		} catch (e) {
			return errorResult(`Rebuild/reload failed: ${e.message}`);
		}
	},
);

// =============================================================================
// Start the MCP server
// =============================================================================
async function main() {
	const transport = new StdioServerTransport();
	await server.connect(transport);

	// Clean up on exit
	process.on('SIGINT', async () => {
		await cleanup();
		process.exit(0);
	});
	process.on('SIGTERM', async () => {
		await cleanup();
		process.exit(0);
	});
}

main().catch(e => {
	console.error('MCP server error:', e);
	process.exit(1);
});
