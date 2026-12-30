/* oxlint-disable no-empty-pattern */
import type { ChildProcess } from 'node:child_process';
import { execSync, spawn } from 'node:child_process';
import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as process from 'node:process';
import { pathToFileURL } from 'node:url';
import type { ElectronApplication, Page } from '@playwright/test';
import { _electron, test as base } from '@playwright/test';
import { downloadAndUnzipVSCode } from '@vscode/test-electron/out/download';
import { GitFixture } from './fixtures/git.js';
import type { SignInOptions } from './fixtures/gkSignIn.js';
import {
	gkEnvironment,
	gkEnvironmentUserSettings,
	signInToGitKraken,
	withoutSignInSecrets,
} from './fixtures/gkSignIn.js';
import { gitlensLogFiles } from './fixtures/testRepository.js';
import { VSCodeEvaluator } from './fixtures/vscodeEvaluator.js';
import { GitLensPage } from './pageObjects/gitLensPage.js';

export { expect } from '@playwright/test';
export { GitFixture } from './fixtures/git.js';
export { canSignIn, requiredIntegrations } from './fixtures/gkSignIn.js';
export type { VSCode } from './fixtures/vscodeEvaluator.js';

/** GitLens extension identifier (publisher.name) */
const gitlensExtensionId = 'eamodio.gitlens';

/**
 * Waits for the GitLens extension host to activate, polling `extensions.getExtension().isActive`.
 * This is editor-agnostic (works on VS Code and forks like Cursor) since it doesn't depend on any
 * workbench UI chrome, unlike the activity-bar-based {@link GitLensPage.waitForActivation}.
 */
async function waitForGitLensActivation(evaluate: VSCodeEvaluator['evaluate'], timeout = 30000): Promise<void> {
	const start = Date.now();
	let lastError: unknown;
	while (Date.now() - start < timeout) {
		try {
			const active = await evaluate(
				(vscode, id) => vscode.extensions.getExtension(id)?.isActive === true,
				gitlensExtensionId,
			);
			if (active) return;
		} catch (ex) {
			// Extension host / test server may not be ready yet; keep polling
			lastError = ex;
		}
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	const detail = lastError instanceof Error ? lastError.message : '';
	throw new Error(`GitLens did not activate within ${timeout}ms${detail ? `: ${detail}` : ''}`);
}

async function assertGitLensUnderTest(evaluate: VSCodeEvaluator['evaluate'], extensionPath: string): Promise<void> {
	const loaded = await evaluate((vscode, id) => {
		const extension = vscode.extensions.getExtension(id);
		return extension != null
			? { path: extension.extensionPath, version: String(extension.packageJSON.version) }
			: undefined;
	}, gitlensExtensionId);

	const normalize = (p: string) => {
		const resolved = existsSync(p) ? realpathSync(p) : path.resolve(p);
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	};
	if (loaded == null || normalize(loaded.path) !== normalize(extensionPath)) {
		throw new Error(
			`The editor activated ${loaded != null ? `GitLens ${loaded.version} from ${loaded.path}` : 'no GitLens'}, not the build under test in ${extensionPath}`,
		);
	}
}

/**
 * Some VS Code forks hard-gate their entire workbench behind a full-screen sign-in wall on a fresh
 * (unauthenticated) profile — every CI run and every harness-created temp profile is such a profile.
 * Both walls were confirmed by launching the fork on a fresh profile and dumping the overlay's DOM:
 * - Cursor: `.onboarding-v2-overlay` ("Sign Up / Log In", "Cursor's AI features require you to be
 *   logged in") — no "continue without an account" affordance, workbench stuck in `nomaineditorarea
 *   nosidebar`.
 * - Kiro: `kiro-sign-in-page` — a full-screen "Sign in" page ("By signing in, you agree to the AWS
 *   Customer Agreement, Service Terms, and Privacy Notice"), the only action being AWS Builder ID
 *   sign-in. No skip / continue-without-account affordance exists.
 *
 * Neither can be bypassed — each needs a real auth token we won't (and CI can't) carry, and seeding
 * the non-auth onboarding flags into `state.vscdb` does not lift them (verified). Every pointer event
 * is swallowed, so UI-driven specs would each burn their full 30s click timeout before failing.
 *
 * So detect it and fail fast with a clear message. On such a login-walled fork this throws during the
 * (worker-scoped) `vscode` fixture setup, turning each doomed UI spec into an immediate, self-explanatory
 * failure instead of a 30s-per-click timeout. These forks are also excluded from the CI matrix entirely
 * (`editors.ts` `runInCI: false`) — fail-fast alone doesn't bound the job, since a thrown worker fixture
 * can't be reused, so each retry relaunches the editor into the same wall until the job is cancelled.
 * They stay `experimental` and locally runnable (`--project=<id>` on an authenticated machine). No-op on
 * VS Code and forks that reach a normal workbench (Windsurf/Positron).
 */
async function assertWorkbenchReachable(page: Page, editorId: string): Promise<void> {
	if (editorId === 'vscode') return;

	// Overlays that gate the whole workbench and swallow every click: Cursor's `.onboarding-v2-overlay`
	// and Kiro's `kiro-sign-in-page`, both hard login walls with no dismiss affordance (verified against a
	// fresh-profile DOM dump). Fail fast with a clear message instead of letting each UI spec burn its full
	// click timeout.
	for (const selector of ['.onboarding-v2-overlay', 'kiro-sign-in-page']) {
		if ((await page.locator(selector).count()) > 0) {
			throw new Error(
				`E2E editor "${editorId}" is showing a sign-in overlay (${selector}) on this fresh profile and ` +
					`its workbench is unreachable — UI-driven specs cannot run without dismissing it or an ` +
					`authenticated account (see docs/testing.md). This is a known structural limitation of the ` +
					`fork, not a product or harness bug.`,
			);
		}
	}
}

/** Xvfb display number used for headless Linux testing */
const XVFB_DISPLAY = ':99';

/** Xvfb process reference for cleanup */
let xvfbProcess: ChildProcess | undefined;

/**
 * Ensures Xvfb is running for headless Linux environments (WSL/SSH).
 * Returns the DISPLAY value to use, or undefined if not needed.
 */
function ensureXvfb(): string | undefined {
	// Only needed on Linux without a display
	if (process.platform !== 'linux' || process.env.DISPLAY) {
		return process.env.DISPLAY;
	}

	try {
		// Check if Xvfb is available
		execSync('which Xvfb', { stdio: 'ignore' });

		// Check if Xvfb is already running on our display
		try {
			execSync(`xdpyinfo -display ${XVFB_DISPLAY}`, { stdio: 'ignore' });
			// Already running
			return XVFB_DISPLAY;
		} catch {
			// Not running, start it
		}

		// Start Xvfb
		xvfbProcess = spawn('Xvfb', [XVFB_DISPLAY, '-screen', '0', '1920x1080x24'], {
			detached: true,
			stdio: 'ignore',
		});
		xvfbProcess.unref();

		// Give Xvfb time to start
		execSync('sleep 0.5');

		return XVFB_DISPLAY;
	} catch {
		// Xvfb not available
		return undefined;
	}
}

/**
 * Patches the test VS Code's product.json to disable the win32VersionedUpdate mutex check.
 *
 * On Windows, VS Code checks for a `vscode-updating` mutex created by the InnoSetup installer.
 * If the system VS Code is being updated (installer waiting for VS Code to restart), this mutex
 * is active and causes the test VS Code instance to exit immediately with:
 *   "Code is currently being updated. Please wait for the update to complete before launching."
 *
 * Setting `win32VersionedUpdate: false` bypasses this check for the isolated test instance.
 */
function patchTestVSCodeProductJson(vscodePath: string): void {
	if (process.platform !== 'win32') return;

	const vscodeDir = path.dirname(vscodePath);
	for (const entry of readdirSync(vscodeDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;

		const productJsonPath = path.join(vscodeDir, entry.name, 'resources', 'app', 'product.json');
		if (!existsSync(productJsonPath)) continue;

		const product = JSON.parse(readFileSync(productJsonPath, 'utf8')) as Record<string, unknown>;
		if (product['win32VersionedUpdate']) {
			product['win32VersionedUpdate'] = false;
			writeFileSync(productJsonPath, JSON.stringify(product, null, '\t'));
		}
		break;
	}
}

/**
 * Force-kills an editor process tree by its main PID.
 *
 * Neither Windows nor POSIX cascades termination to child processes, so a worker whose
 * `electronApp.close()` hangs or half-completes (timed-out or crashed editor) leaves orphaned
 * renderer / GPU / utility / spawned-`git` children behind — visible locally as a pile of stray
 * `Cursor`/`Code`/`git`/`chrome_crashpad_handler` processes after a run, and on CI as leaked sockets.
 * Reap the whole tree, not just the main PID:
 * - Windows: `taskkill /T` walks and kills the child tree from the still-live main PID.
 * - POSIX: SIGKILL the process *group* (`-pid`). Playwright launches the editor detached, so it leads
 *   its own group and its children (renderers/GPU/utility/language servers) share the group id; a lone
 *   `kill pid` would leave them orphaned. Fall back to the single PID if it isn't a group leader
 *   (`kill -pid` → ESRCH), which only matters for `pid` == its own group.
 * A no-op when the process already exited cleanly (the happy path). Scoped strictly to this instance's
 * PID/group so it never touches the developer's own editor windows.
 */
function killProcessTree(pid: number | undefined): void {
	if (pid == null) return;

	try {
		if (process.platform === 'win32') {
			execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
		} else {
			try {
				// Negative pid targets the process group led by `pid` — reaps the editor's children too.
				process.kill(-pid, 'SIGKILL');
			} catch {
				// Not a group leader (no group with that id) — fall back to the main process.
				process.kill(pid, 'SIGKILL');
			}
		}
	} catch {
		// Already gone / no such process — nothing to clean up.
	}
}

/** Ensures the E2E runner is built before tests run */
function ensureRunnerBuilt(): void {
	const runnerDist = path.join(__dirname, 'runner', 'dist', 'index.js');
	if (!existsSync(runnerDist)) {
		const rootDir = path.resolve(__dirname, '../..');
		execSync('pnpm run build:e2e-runner', { cwd: rootDir, stdio: 'inherit' });
	}
}

/** Default VS Code settings applied to all E2E tests */
const defaultUserSettings: Record<string, unknown> = {
	// Disable telemetry
	'telemetry.telemetryLevel': 'off',
	// Disable distracting UI elements
	'workbench.tips.enabled': false,
	'workbench.startupEditor': 'none',
	'workbench.enableExperiments': false,
	'workbench.welcomePage.walkthroughs.openOnInstall': false,
	// Disable extension recommendations
	'extensions.ignoreRecommendations': true,
	'extensions.autoUpdate': false,
	// Disable update checks
	'update.mode': 'none',
	// Use custom dialogs for consistent behavior
	'files.simpleDialog.enable': true,
	'window.dialogStyle': 'custom',
	// Same reason, for menus: a spec can only read a menu the editor renders into the DOM, and this
	// setting covers context menus too ("This also affects the context menu appearance"). Linux and
	// Windows already draw them that way — measured, the menu specs pass there without it — so pinning
	// it changes nothing on those and keeps macOS, where the OS draws them instead, from being a
	// platform the suite silently cannot test.
	'window.menuStyle': 'custom',

	'gitlens.outputLevel': 'debug',
	'gitlens.telemetry.enabled': false,
	// Skip onboarding/welcome screens — ephemeral test environments shouldn't show welcome views
	'gitlens.advanced.skipOnboarding': true,

	// Load-bearing for the whole MCP suite, not a preference. GitLens registers its CLI/MCP IPC
	// handlers — and publishes the discovery file the `mcpClient` fixture matches on — inside
	// `gkCliService.startIpc`, which only runs while AI features are enabled. With this off the
	// fixture finds no discovery file and every `gitlens_*` call answers an `isError` result carrying
	// `"GitLens '<tool>' server not found"` — like every other handler failure since CLI v3.1.76 — so a
	// change to the packaged default would read as an unrelated MCP outage. Pinned explicitly.
	'gitlens.ai.enabled': true,

	// Pinned off for the same class of reason. `isInsidersCLIEnabled` falls back to
	// pre-release-or-debugging when this is unset, and pre-release builds are date-versioned, so on
	// one of those every instance would install the GK CLI's PRE-RELEASE proxy and core — the whole
	// MCP suite would silently assert a moving release candidate's surface, and
	// `mcpCliChannel.test.ts` (which overrides this to `true`) would go vacuously green with the
	// setting doing nothing. Pinning it makes that override mean something everywhere.
	'gitlens.gitkraken.cli.insiders.enabled': false,

	// Quiet VS Code's built-in Git extension. These tests drive git through the CLI + GitLens (never
	// the built-in SCM UI), but the built-in extension watches `.git` and periodically refreshes/
	// fetches — grabbing `.git/index.lock` mid-operation. Under a 4-worker CI runner that contends with
	// the CLI `git rebase`/merge the specs run, hanging them to the test timeout (the rebase.test.ts
	// flake). Disabling its background activity removes the lock contention without affecting GitLens.
	'git.autorefresh': false,
	'git.autofetch': false,
	'git.autoStash': false,

	// Associate git-rebase-todo files with GitLens rebase editor
	// TODO: is this needed?
	'workbench.editorAssociations': {
		'git-rebase-todo': 'gitlens.rebase',
	},
};

export interface LaunchOptions {
	vscodeVersion?: string;
	/**
	 * Absolute path to a VS Code-compatible editor binary (e.g. Cursor, Windsurf, Trae).
	 * When set, the harness launches this binary instead of downloading VS Code.
	 * Per-spec escape hatch; the normal path is the `editorExecutablePath` worker option set by
	 * Playwright projects (see editors.ts / playwright.config.ts).
	 */
	executablePath?: string;
	/**
	 * User settings to apply to VS Code.
	 * These are merged with (and override) the default test settings.
	 */
	userSettings?: Record<string, unknown>;
	/**
	 * Optional async setup callback that runs before VS Code launches.
	 * Use this to create a test repo, files, or any other setup needed.
	 * Returns the path to open in VS Code.
	 * If not provided, opens the extension folder.
	 */
	setup?: () => Promise<string>;
	/**
	 * Display locale to launch VS Code in — one of the ids in {@link languagePackFixtures}: the
	 * `'qps-ploc'` pseudo-locale, or a locale GitLens actually ships a catalog for. Requesting one
	 * seeds this worker's `--extensions-dir` / `--user-data-dir` with that locale's offline fixture
	 * language pack from {@link languagePackFixturesDir} — no Marketplace install, no extra launch —
	 * and passes `--locale=<id>` so `vscode.env.language` (and GitLens' own `l10n` bundle selection)
	 * resolves to it. Every fixture's own translations are empty, so VS Code's core UI stays English;
	 * only GitLens' strings render translated. Measured: an empty pack is enough for a real locale
	 * too — VS Code accepts it and builds its NLS cache (`<user-data-dir>/clp/<hash>`), and both the
	 * runtime (`l10n.t`) and manifest (`package.nls.<id>.json`) catalogs resolve.
	 */
	locale?: string;
	// SEE: Windsurf 1.1.3 (Code 1.105) ignores `--log <extension-id>:<level>`, measured 0 debug lines — global only
	logLevel?: 'debug' | 'trace';
	/**
	 * Sign this worker in to the GitKraken test account before its tests run (#5682) — unattended, with the
	 * `GK_E2E_ACCESS_TOKEN_COOKIE` secret; see `fixtures/gkSignIn.ts`. `true` requires the default providers.
	 * Gate the spec with `test.skip(!canSignIn(), …)`: without the secret the worker would fail to start.
	 * Every sign-in mints a non-expiring account token, so opt in only where an account is needed.
	 */
	signIn?: boolean | SignInOptions;
}

/** Where the offline fixture language packs backing {@link LaunchOptions.locale} live, one dir per locale. */
const languagePackFixturesDir = path.join(__dirname, 'fixtures', 'language-packs');
/**
 * Each entry's `extensionId` must match `publisher`.`name` in its fixture's package.json. `label` is
 * cosmetic — measured: VS Code rewrites the whole `languagepacks.json` entry on first launch, taking the
 * label from the pack's own `localizedLanguageName` — but it is written anyway to keep the seeded file
 * the same shape a real language-pack install leaves behind.
 */
const languagePackFixtures: Record<string, { extensionId: string; label: string }> = {
	'qps-ploc': { extensionId: 'gitlens.e2e-pseudo-language-pack', label: 'Pseudo' },
	es: { extensionId: 'gitlens.e2e-es-language-pack', label: 'Spanish' },
	'zh-cn': { extensionId: 'gitlens.e2e-zh-cn-language-pack', label: 'Chinese (Simplified)' },
	'zh-tw': { extensionId: 'gitlens.e2e-zh-tw-language-pack', label: 'Chinese (Traditional)' },
	he: { extensionId: 'gitlens.e2e-he-language-pack', label: 'Hebrew' },
};
/** Must match `version` in every fixture's package.json. */
const languagePackFixtureVersion = '1.0.0';

/**
 * Serializes an absolute path as a VS Code `URI` in the JSON shape it round-trips through its own
 * `extensions.json` (a real `--install-extension`'s `location` field has this exact shape —
 * `$mid: 1` marks it for VS Code's own URI reviver).
 */
function fileUriJson(fsPath: string): { $mid: number; fsPath: string; external: string; path: string; scheme: string } {
	// VS Code revives the URI from `path`, which is the URI path (`/C:/...` on Windows), not the native `fsPath`
	const url = pathToFileURL(fsPath);
	return { $mid: 1, fsPath: fsPath, external: url.href, path: decodeURIComponent(url.pathname), scheme: 'file' };
}

export interface VSCodeInstance {
	electron: {
		app: ElectronApplication;
		/** Path to the VS Code executable for this test instance */
		executablePath: string;
		/** Launch arguments used for this VS Code instance (for reuse in sequence editor, etc.) */
		args: string[];
		/** Path to the workspace opened in VS Code */
		workspacePath: string;
	};
	gitlens: GitLensPage;
	page: Page;
}

/** Base fixtures for all E2E tests */
interface BaseFixtures {
	gitlensLogOnFailure: void;
	createTempFolder: () => Promise<string>;
	/**
	 * Creates and initializes a new Git repository in a temporary directory.
	 * The repository is automatically cleaned up after the test.
	 * Returns a GitFixture instance for interacting with the repository.
	 */
	createGitRepo: () => Promise<GitFixture>;
}

interface WorkerFixtures {
	vscode: VSCodeInstance;
	vscodeOptions: LaunchOptions;
	/** Editor identity for this project (e.g. 'vscode', 'windsurf'); set by Playwright projects. */
	editorId: string;
	/** Absolute path to the editor binary; empty means download VS Code. Set by Playwright projects. */
	editorExecutablePath: string;
}

// KEEP: a signed-in worker never sets it; its log can carry account data, and the report keeps attachments
let workerUserDataDir: string | undefined;
let workerHadTest = false;
const gitlensLogAttachmentMaxBytes = 512 * 1024;

function gitlensLogSizes(): Map<string, number> {
	const files = workerUserDataDir != null ? gitlensLogFiles([`--user-data-dir=${workerUserDataDir}`]) : undefined;
	const sizes = new Map<string, number>();
	for (const file of files ?? []) {
		try {
			sizes.set(file, statSync(file).size);
		} catch {
			// KEEP: a log rotated away between the walk and the stat must not fail the test
		}
	}
	return sizes;
}

function gitlensLogSince(before: Map<string, number>): string | undefined {
	const parts: string[] = [];
	for (const [file, size] of gitlensLogSizes()) {
		const previous = before.get(file) ?? 0;
		const start = Math.max(previous <= size ? previous : 0, size - gitlensLogAttachmentMaxBytes);
		if (size <= start) continue;

		const buffer = Buffer.alloc(size - start);
		try {
			const fd = openSync(file, 'r');
			try {
				readSync(fd, buffer, 0, buffer.length, start);
			} finally {
				closeSync(fd);
			}
		} catch {
			continue;
		}
		parts.push(`=== ${path.basename(file)} (bytes ${start}-${size}) ===\n${buffer.toString('utf8')}`);
	}
	return parts.length ? parts.join('\n') : undefined;
}

export const test = base.extend<BaseFixtures, WorkerFixtures>({
	// Default options (can be overridden per-file)
	vscodeOptions: [{ vscodeVersion: process.env.VSCODE_VERSION ?? 'stable' }, { scope: 'worker', option: true }],

	// Editor identity — set per-project (see editors.ts / playwright.config.ts).
	// Defaults target VS Code so a config-less run (or the `vscode` project) downloads VS Code.
	editorId: ['vscode', { scope: 'worker', option: true }],
	editorExecutablePath: ['', { scope: 'worker', option: true }],

	// vscode launches VS Code with GitLens extension (shared per worker)
	vscode: [
		async ({ vscodeOptions, editorId, editorExecutablePath }, use) => {
			const setupStarted = Date.now();
			// Ensure the E2E runner is built (handles VS Code extension skipping globalSetup)
			ensureRunnerBuilt();

			// A signed-in worker needs an explicit backend (GK_E2E_ENV) — check it before anything needs cleaning up
			if (vscodeOptions.signIn) {
				gkEnvironment();
			}

			const tempDir = await createTmpDir();
			// Resolve the editor binary: project-provided path (forks like Cursor/Windsurf/Kiro),
			// then a per-spec override, else download VS Code. `||` (not `??`) so an empty path falls through.
			const executableOverride = editorExecutablePath || vscodeOptions.executablePath;
			// A fork project MUST supply a binary — never silently fall back to downloading VS Code, which
			// would run the wrong editor under the fork's project name (a false-green result).
			if (editorId !== 'vscode' && !executableOverride) {
				throw new Error(
					`E2E project "${editorId}" requires an editor binary path (env not set); refusing to fall back to VS Code`,
				);
			}

			const vscodePath =
				executableOverride || (await downloadAndUnzipVSCode(vscodeOptions.vscodeVersion ?? 'stable'));
			// Patch product.json to prevent installer-mutex false positive on Windows
			patchTestVSCodeProductJson(vscodePath);
			const extensionPath = path.join(__dirname, '..', '..');
			const runnerPath = path.join(__dirname, 'runner', 'dist');
			const userDataDir = path.join(tempDir, 'user-data');
			if (!vscodeOptions.signIn) {
				workerUserDataDir = userDataDir;
			}

			// Write user settings before launching VS Code
			const settingsDir = path.join(userDataDir, 'User');
			await mkdir(settingsDir, { recursive: true });
			const mergedSettings = {
				...defaultUserSettings,
				// A signed-in worker points GitLens at the same backend as its cookie (GK_E2E_ENV)
				...(vscodeOptions.signIn ? gkEnvironmentUserSettings() : undefined),
				...vscodeOptions.userSettings,
			};
			await writeFile(path.join(settingsDir, 'settings.json'), JSON.stringify(mergedSettings, null, '\t'));

			// Run setup callback if provided, otherwise open extension folder
			const workspacePath = vscodeOptions.setup ? await vscodeOptions.setup() : extensionPath;

			const extensionsDir = path.join(tempDir, 'extensions');

			// Ensure Xvfb is running for headless Linux environments
			const display = ensureXvfb();

			// On Linux, VS Code (and forks) create a single-instance IPC socket under $XDG_RUNTIME_DIR
			// (default /run/user/<uid>). Headless environments without a systemd login session — CI under
			// xvfb, non-interactive WSL — often have no such dir, so the socket `listen` fails with EACCES
			// at launch (forks like Positron abort on this where VS Code falls back). Give each worker its
			// own writable runtime dir: fixes access and avoids cross-worker socket-name collisions.
			let runtimeDir: string | undefined;
			if (process.platform === 'linux') {
				runtimeDir = path.join(tempDir, 'xdg-runtime');
				await mkdir(runtimeDir, { recursive: true });
				await chmod(runtimeDir, 0o700);
			}

			// A signed-in worker gets its own XDG_DATA_HOME: after signing in GitLens runs `gk auth login` with the
			// account's token, and the GK CLI keeps its install and sessions under XDG_DATA_HOME (read first on every
			// platform). Without this a local run would replace the machine-wide CLI login with the test account and
			// leave its non-expiring token behind; the worker's temp dir is deleted at teardown.
			//
			// And its own home directory: XDG_DATA_HOME alone doesn't keep the editor off the developer's real home.
			// GitLens' shared GitKraken store prefers a legacy `~/.gk` over XDG_DATA_HOME whenever that exists, so a
			// local run would read the repository locations other runs left there (#6122) and add its own temp
			// clones; a signed-in run also creates files under `~/.claude*` and `~/.copilot`. `os.homedir()` reads
			// USERPROFILE on Windows and HOME elsewhere.
			let dataDir: string | undefined;
			let homeDir: string | undefined;
			if (vscodeOptions.signIn) {
				dataDir = path.join(tempDir, 'xdg-data');
				await mkdir(dataDir, { recursive: true });
				homeDir = path.join(tempDir, 'home');
				await mkdir(homeDir, { recursive: true });
			}

			const launchEnv = {
				// The sign-in credentials (`GK_E2E_*`) stay in this process: the sign-in fixture reads them here, and
				// nothing the editor spawns — GitLens, git, the GK CLI, the MCP server — needs them
				...withoutSignInSecrets(),
				// Allows Claude Code and other CLI agents run the tests from within VS Code
				ELECTRON_RUN_AS_NODE: undefined!,
				// Set DISPLAY for headless Linux (Xvfb)
				...(display ? { DISPLAY: display } : {}),
				// Per-worker writable runtime dir for the editor's IPC socket (see note above)
				...(runtimeDir ? { XDG_RUNTIME_DIR: runtimeDir } : {}),
				// Per-worker GK CLI data and home for signed-in workers (see note above)
				...(dataDir ? { XDG_DATA_HOME: dataDir } : {}),
				...(homeDir ? { HOME: homeDir, USERPROFILE: homeDir } : {}),
			};

			// A requested non-English `locale` needs two files seeded BEFORE launch — no Marketplace
			// install, no extra launch, entirely offline:
			//  1. The fixture extension itself, copied under `--extensions-dir`, and an
			//     `extensions.json` there naming it — this is the SAME manifest VS Code's own
			//     `--install-extension` writes, and (confirmed: `--list-extensions` reads it with no
			//     window at all) the one thing VS Code actually consults for "what's installed", so a
			//     real install's scan-and-register dance isn't needed.
			//  2. `languagepacks.json` in `--user-data-dir`, naming the locale and pointing at the
			//     fixture's (empty) translations file — the CLI's own `--install-extension` never
			//     writes this either (confirmed by inspection), so `--locale` would silently fall back
			//     to English without it.
			if (vscodeOptions.locale != null && vscodeOptions.locale !== 'en') {
				const fixture = languagePackFixtures[vscodeOptions.locale];
				if (fixture == null) {
					throw new Error(
						`E2E locale "${vscodeOptions.locale}" is not supported — supported locales are ${Object.keys(languagePackFixtures).join(', ')} (tests/e2e/fixtures/language-packs).`,
					);
				}

				const extensionDir = path.join(extensionsDir, `${fixture.extensionId}-${languagePackFixtureVersion}`);
				await cp(path.join(languagePackFixturesDir, vscodeOptions.locale), extensionDir, { recursive: true });

				// The shape VS Code's own `--install-extension` writes into `--extensions-dir`, minus
				// the marketplace-only `metadata` block (a local extension has no gallery record).
				await writeFile(
					path.join(extensionsDir, 'extensions.json'),
					JSON.stringify([
						{
							identifier: { id: fixture.extensionId },
							version: languagePackFixtureVersion,
							location: fileUriJson(extensionDir),
							relativeLocation: path.basename(extensionDir),
						},
					]),
				);

				// The shape VS Code's own extension scan writes into `--user-data-dir` after a real
				// language-pack install (confirmed by inspecting one). `hash` is just a cache-directory
				// key VS Code picks itself normally; any string works.
				await writeFile(
					path.join(userDataDir, 'languagepacks.json'),
					JSON.stringify({
						[vscodeOptions.locale]: {
							hash: 'e2e-fixture',
							label: fixture.label,
							extensions: [
								{
									extensionIdentifier: { id: fixture.extensionId },
									version: languagePackFixtureVersion,
								},
							],
							translations: { vscode: path.join(extensionDir, 'translations', 'main.i18n.json') },
						},
					}),
				);
			}

			const options: { executablePath: string; args: string[] } = {
				executablePath: vscodePath,
				args: [
					'--no-sandbox',
					'--disable-gpu-sandbox',
					'--disable-updates',
					'--skip-welcome',
					'--skip-release-notes',
					'--disable-workspace-trust',
					`--extensionDevelopmentPath=${extensionPath}`,
					`--extensionTestsPath=${runnerPath}`,
					`--extensions-dir=${extensionsDir}`,
					`--user-data-dir=${userDataDir}`,
					// KEEP: Positron writes its logs under the user's home instead of `--user-data-dir`; specs read GitLens' log from the profile
					`--logsPath=${path.join(userDataDir, 'logs')}`,
					...(vscodeOptions.locale != null ? [`--locale=${vscodeOptions.locale}`] : []),
					...(vscodeOptions.logLevel != null ? [`--log=${vscodeOptions.logLevel}`] : []),
					workspacePath,
				],
			} satisfies Parameters<typeof _electron.launch>[0];

			// Bringing up the editor + its in-process test server can transiently fail under
			// parallel-launch contention: Electron aborts with `Process failed to launch`, or the test
			// server doesn't print its ready line before the connect deadline. Most visible on the
			// heavier forks (Windsurf/Positron) when several workers spawn at once. Retry launch+connect
			// a few times so a contended worker recovers instead of failing the whole shard. Each
			// attempt keeps the SAME per-attempt connect timeout, so a healthy worker still starts
			// immediately — only a genuinely failed spawn pays the (failure-path) retry cost.
			const maxLaunchAttempts = 3;
			let electronApp!: ElectronApplication;
			let evaluator!: VSCodeEvaluator;
			for (let attempt = 1; attempt <= maxLaunchAttempts; attempt++) {
				let app: ElectronApplication | undefined;
				try {
					app = await _electron.launch({ ...options, env: launchEnv });
					evaluator = await VSCodeEvaluator.connect(app);
					electronApp = app;
					break;
				} catch (ex) {
					// Tear down the half-started editor (if it launched) so the retry starts clean and
					// no orphan process/socket lingers. Kill the tree first (while the root is live) so the
					// fork's helper children are reaped, then let close() settle Playwright's side.
					killProcessTree(app?.process().pid);
					await app?.close().catch(() => {});
					if (attempt >= maxLaunchAttempts) throw ex;

					// Back-off (failure-path only) to let the launch contention drain before respawning;
					// an immediate relaunch tends to hit the same pressure.
					await new Promise(resolve => setTimeout(resolve, 2000));
				}
			}
			const evaluate = evaluator.evaluate.bind(evaluator);
			// Main editor PID, captured up-front so teardown can force-kill the tree even if setup below
			// throws (e.g. the fail-fast sign-in-wall guard) before `use()` is ever reached.
			const editorPid = electronApp.process().pid;

			try {
				const page = await electronApp.firstWindow();
				// KEEP: Xvfb has no window manager; at the default size Positron overflows the GitLens activity bar tab
				if (process.platform === 'linux') {
					await electronApp.evaluate(({ BrowserWindow }) => {
						for (const window of BrowserWindow.getAllWindows()) {
							window.setBounds({ x: 0, y: 0, width: 1920, height: 1080 });
						}
					});
				}

				const gitlens = new GitLensPage(page, evaluate);

				// Wait for GitLens to activate before providing to tests.
				// Gate on the extension host (editor-agnostic) so this works on VS Code as well as
				// forks like Cursor whose customized UI has no standard activity bar to key off of.
				await waitForGitLensActivation(evaluate);
				await assertGitLensUnderTest(evaluate, extensionPath);

				// Fail fast (with a clear message) on a login-walled fork whose workbench is unreachable on a
				// fresh profile (Cursor's or Kiro's sign-in wall) instead of letting every UI spec burn its
				// click timeout.
				await assertWorkbenchReachable(page, editorId);

				// On editors with a standard activity bar, also wait for the GitLens tab to paint so
				// UI-driven tests have a settled workbench. Skipped on forks without one (e.g. Cursor),
				// and under a non-English `locale` — that lookup matches the literal English tab name,
				// but GitLens' OWN activity-bar container title (`%viewsContainer.gitlens.title%`) is
				// itself a translatable manifest string, so under a pseudo-locale the accessible name
				// is never "GitLens" (confirmed live: the tab renders, `gitlens.*` commands are fully
				// registered, only this literal-name match fails). `waitForGitLensActivation` above
				// already proved the extension is active; this check is a bonus paint signal only.
				const skipActivityBarSettleCheck = vscodeOptions.locale != null && vscodeOptions.locale !== 'en';
				if (
					!skipActivityBarSettleCheck &&
					(await page.locator('[id="workbench.parts.activitybar"]').count()) > 0
				) {
					await gitlens.waitForActivation();
				}

				if (vscodeOptions.signIn) {
					await signInToGitKraken(
						evaluate,
						gitlens,
						vscodeOptions.signIn === true ? undefined : vscodeOptions.signIn,
						{
							logFiles: () => gitlensLogFiles(options.args),
							// KEEP: below this fixture's own timeout, which would replace the sign-in error
							deadline: setupStarted + 160_000,
						},
					);
				}

				await use({
					electron: { app: electronApp, ...options, workspacePath: workspacePath },
					gitlens: gitlens,
					page: page,
				} satisfies VSCodeInstance);
			} finally {
				// Cleanup — runs on the happy path AND when setup above throws, so a failed worker never
				// leaks its editor.
				evaluator.close();
				// Force-kill the whole process tree BEFORE close(): Windows doesn't cascade termination, and
				// once the main process has exited a `taskkill /T` can no longer walk to its (now-orphaned)
				// children — so a post-close kill misses the fork's helper processes (language servers,
				// GPU/utility/renderer). Killing from the still-live root reaps them all; close() then just
				// settles Playwright's side.
				killProcessTree(editorPid);
				await electronApp.close().catch(() => {});
				// With retries: on Windows the killed processes' files stay locked for a moment, and a single attempt
				// left the worker's profile behind — for a signed-in worker, with its account session. That one must
				// not be left unnoticed (a shared runner keeps it), so its failure fails the run.
				await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
					(ex: unknown) => {
						console.warn(`[e2e] could not remove the worker's temp dir ${tempDir}: ${String(ex)}`);
						if (vscodeOptions.signIn) throw ex;
					},
				);
			}
		},
		// Worker-fixture setup timeout. Must be large enough for the launch+connect RETRY loop above to
		// actually run to completion: one failing attempt costs up to ~launch(≤30s) + connect(≤30s), so
		// 3 attempts + back-offs need ~2-3 min. The old default (the 60s test timeout) let only the first
		// attempt run before firing — so on a heavy/contended fork (Positron/Windsurf) a transient slow
		// launch failed the whole worker instead of recovering on retry. The happy path is unaffected
		// (a healthy editor starts in seconds).
		{ scope: 'worker', timeout: 180_000 },
	],

	gitlensLogOnFailure: [
		async ({}, use, testInfo) => {
			// KEEP: a spec can launch the editor in `beforeAll`; the worker's first test still gets the log since launch
			const before = workerHadTest ? gitlensLogSizes() : new Map<string, number>();
			workerHadTest = true;
			await use();
			if (testInfo.status === testInfo.expectedStatus || testInfo.status === 'skipped') return;

			const log = gitlensLogSince(before);
			if (log) {
				await testInfo.attach('gitlens-log', { body: log, contentType: 'text/plain' });
			}
		},
		{ auto: true },
	],

	createGitRepo: async ({}, use) => {
		const repos: GitFixture[] = [];
		await use(async () => {
			const dir = await createTmpDir();
			const git = new GitFixture(dir);
			await git.init();
			repos.push(git);
			return git;
		});
		// Cleanup after test
		for (const repo of repos) {
			await rm(repo.repoPath, { recursive: true, force: true }).catch(() => {});
		}
	},

	createTempFolder: async ({}, use) => {
		const dirs: string[] = [];
		await use(async () => {
			const dir = await createTmpDir();
			dirs.push(dir);
			return dir;
		});
		// Cleanup after test
		for (const dir of dirs) {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	},
});

export async function createTmpDir(): Promise<string> {
	return realpath(await mkdtemp(path.join(os.tmpdir(), 'gltest-e2e-')));
}

export function requirePrecondition(met: boolean, reason: string): void {
	if (met) return;

	if (process.env.E2E_REQUIRE_PRECONDITIONS) {
		throw new Error(`Precondition not met (E2E_REQUIRE_PRECONDITIONS): ${reason}`);
	}

	base.skip(true, `${reason} (fails under E2E_REQUIRE_PRECONDITIONS)`);
}
