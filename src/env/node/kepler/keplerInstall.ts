import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { WriteStream } from 'node:fs';
import { createWriteStream, existsSync } from 'node:fs';
import {
	access,
	chmod,
	constants,
	copyFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { arch, env, platform } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { CancelledRunError, run, RunError } from '@gitlens/utils/env/node/exec.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getKeplerInstallPaths, getKeplerProductName } from '../../../plus/kepler/keplerProviders.js';
import type {
	KeplerInstallOptions,
	KeplerInstallResult,
	KeplerManifest,
	KeplerRelease,
	KeplerReleaseTarget,
} from '../../../plus/kepler/keplerRelease.js';
import {
	createKeplerDesktopEntry,
	getKeplerAppImagePath,
	getKeplerDesktopEntryPath,
	getKeplerInstallFailureCode,
	getKeplerReleaseTarget,
	getKeplerWindowsProtocolCommand,
	KeplerInstallError,
	keplerWindowsProtocolKey,
	keplerWindowsRegistryKey,
	parseKeplerInstallLocation,
	parseKeplerManifest,
	parseKeplerVersion,
	resolveKeplerReleaseFromManifest,
	setKeplerSchemeHandlerInMimeApps,
} from '../../../plus/kepler/keplerRelease.js';
import type { KeplerChannel } from '../../../plus/kepler/keplerService.js';

const launchServicesRegister =
	'/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** Max time with no download progress before the download is treated as stalled. */
const downloadStallTimeout = 60_000; // 60s
const downloadRetries = 3;
const downloadRetryDelay = 1_000; // 1s
const authenticodeTimeout = 180_000; // 180s
/** Total-duration cap for the small manifest (or Windows size) request. */
const manifestFetchTimeout = 30_000; // 30s

/** Returns true if the given channel's Kepler app is installed on disk. Node-side implementation. */
export function isKeplerInstalled(channel: KeplerChannel): boolean {
	const paths = getKeplerInstallPaths(channel, platform, {
		home: homedir(),
		localAppData: env.LOCALAPPDATA,
	});
	return paths.some(p => existsSync(p));
}

/**
 * Where Windows' registry says Kepler is installed, when that folder exists — catches an install the
 * path probe in {@link isKeplerInstalled} misses (a custom install folder). The registry exists only on
 * Windows, so on other platforms this always returns `undefined` — even when Kepler is installed. Also
 * `undefined` for other channels, or when Kepler isn't installed.
 */
export async function findKeplerRegistryInstallLocation(channel: KeplerChannel): Promise<string | undefined> {
	if (platform !== 'win32' || channel !== 'production') return undefined;

	try {
		const output = await run(
			getWindowsSystemToolPath('reg.exe'),
			['query', keplerWindowsRegistryKey, '/v', 'InstallLocation'],
			'utf8',
			{
				quiet: true,
				timeout: 10_000,
			},
		);
		const location = parseKeplerInstallLocation(output);
		return location != null && existsSync(location) ? location : undefined;
	} catch {
		// `reg query` exits non-zero when the key or value doesn't exist — Kepler isn't installed
		return undefined;
	}
}

/** The installer this machine needs, or `undefined` when Kepler ships none for it. */
export function getKeplerReleaseTargetForHost(): KeplerReleaseTarget | undefined {
	return getKeplerReleaseTarget(platform, arch);
}

/**
 * Resolves the release to install for this machine: reads the update manifest on macOS and Linux; on
 * Windows, which has no manifest, asks the server for the setup's size only.
 */
export async function getKeplerRelease(target: KeplerReleaseTarget): Promise<KeplerRelease> {
	if (target.manifestUrl == null) {
		const url = target.fileUrl!;
		let size: number | undefined;
		try {
			const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(manifestFetchTimeout) });
			const length = Number(response.headers.get('content-length'));
			size = response.ok && Number.isFinite(length) && length > 0 ? length : undefined;
		} catch {
			// The size is only shown to the user; the download itself reports what fails
		}

		return {
			kind: target.kind,
			url: url,
			fileName: target.fileName,
			version: undefined,
			size: size,
			sha512: undefined,
		};
	}

	let manifest: KeplerManifest;
	let status: string | undefined;
	try {
		const response = await fetch(target.manifestUrl, { signal: AbortSignal.timeout(manifestFetchTimeout) });
		if (!response.ok) {
			status = String(response.status);
			throw new Error(`${response.status} ${response.statusText}`);
		}

		manifest = parseKeplerManifest(await response.text());
	} catch (ex) {
		throw new KeplerInstallError('manifest', `Unable to read ${target.manifestUrl}`, { cause: ex, code: status });
	}

	const release = resolveKeplerReleaseFromManifest(target, manifest);
	if (release == null) {
		throw new KeplerInstallError('manifest', `${target.manifestUrl} does not list ${target.fileName}`, {
			code: 'file-not-listed',
		});
	}

	return release;
}

/**
 * Where macOS' Launch Services says the app that opens `kepler://` links is, when it exists — catches a
 * Kepler the path probe in {@link isKeplerInstalled} misses (one outside the Applications folders).
 * Launch Services exists only on macOS, so on other platforms this always returns `undefined` — even
 * when Kepler is installed. Also `undefined` for other channels, or when no app opens `kepler://` links.
 */
export async function findKeplerLaunchServicesInstallLocation(channel: KeplerChannel): Promise<string | undefined> {
	if (platform !== 'darwin' || channel !== 'production') return undefined;

	try {
		// JavaScript for Automation reaches NSWorkspace through its Objective-C bridge, which needs no
		// Apple Events permission, unlike AppleScript. NSWorkspace leaves out apps in the Trash
		const output = await run(
			'/usr/bin/osascript',
			[
				'-l',
				'JavaScript',
				'-e',
				'ObjC.import("AppKit"); const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("kepler://")); app.isNil() ? "" : app.path.js',
			],
			'utf8',
			{ quiet: true, timeout: 10_000 },
		);
		const location = output.trim();
		return location && existsSync(location) ? location : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Downloads, verifies and installs a Kepler release into a user-owned location — no admin prompt.
 * Throws {@link KeplerInstallError}.
 */
export async function installKepler(
	release: KeplerRelease,
	options?: KeplerInstallOptions,
): Promise<KeplerInstallResult> {
	throwIfCancelled(options?.signal);

	// A silent setup closes a running Kepler, so never run it over an install the path probe missed
	if (release.kind === 'windows-setup') {
		const existing = await findKeplerRegistryInstallLocation('production');
		if (existing != null) return { location: existing, existing: true };
	} else if (release.sha512 == null) {
		// On macOS and Linux the manifest's SHA-512 is the only check on the download
		throw new KeplerInstallError('verify', `The manifest lists no SHA-512 for ${release.fileName}`, {
			code: 'sha512-missing',
		});
	}

	const tempDir = await mkdtemp(join(tmpdir(), 'gitlens-kepler-'));
	try {
		const file = join(tempDir, release.fileName);
		const sha512 = await download(release, file, options);

		throwIfCancelled(options?.signal);
		options?.onProgress?.({ step: 'verify' });
		if (release.sha512 != null) {
			if (sha512 !== release.sha512) {
				throw new KeplerInstallError('verify', `SHA-512 mismatch for ${release.fileName}`, {
					code: 'sha512-mismatch',
				});
			}
		} else {
			await verifyAuthenticode(file, options?.signal);
		}

		throwIfCancelled(options?.signal);
		options?.onProgress?.({ step: 'install' });
		switch (release.kind) {
			case 'mac-zip':
				return { location: await installMacZip(file, tempDir) };
			case 'windows-setup':
				return await installWindowsSetup(file);
			case 'linux-appimage':
				return await installLinuxAppImage(file, options);
		}
	} catch (ex) {
		if (ex instanceof KeplerInstallError) throw ex;
		if (options?.signal?.aborted) throw new KeplerInstallError('cancelled', 'Cancelled', { cause: ex });

		throw new KeplerInstallError('install', 'Unable to install Kepler', { cause: ex });
	} finally {
		void rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new KeplerInstallError('cancelled', 'Cancelled');
}

/** Streams the file to disk, reporting progress and hashing as it goes. Returns the base64 SHA-512. */
async function download(release: KeplerRelease, file: string, options?: KeplerInstallOptions): Promise<string> {
	const signal = options?.signal;
	let hash = createHash('sha512');
	let transferred = 0;
	let total = release.size;
	let resumes = 0;
	let restarts = 0;
	let rangeValidator: string | undefined;
	let receivedAny = false;

	const report = () =>
		options?.onProgress?.({
			step: 'download',
			transferred: transferred,
			total: total,
			resumes: resumes || undefined,
			restarts: restarts || undefined,
		});

	const request = async (
		requestSignal: AbortSignal,
	): Promise<{ body: ReadableStream<Uint8Array>; append: boolean }> => {
		const resuming = transferred > 0 && rangeValidator != null;
		const response = await fetch(release.url, {
			headers: resuming ? { Range: `bytes=${transferred}-`, 'If-Range': rangeValidator! } : undefined,
			signal: requestSignal,
		});
		if (!response.ok || response.body == null) {
			throw new KeplerInstallError('download', `${response.status} ${response.statusText}`, {
				code: String(response.status),
			});
		}

		if (response.status === 206) {
			const range = parseContentRange(response.headers.get('content-range'));
			if (!resuming || range?.start !== transferred) {
				throw new KeplerInstallError('download', 'The server resumed the download at the wrong offset', {
					code: 'range-mismatch',
				});
			}

			total = range.total ?? total;
			resumes++;
			report();
			return { body: response.body, append: true };
		}

		if (transferred > 0) {
			restarts++;
		}
		rangeValidator = getRangeValidator(response.headers);
		hash = createHash('sha512');
		transferred = 0;
		const length = Number(response.headers.get('content-length'));
		total = Number.isFinite(length) && length > 0 ? length : release.size;
		report();
		return { body: response.body, append: false };
	};

	const onChunk = (chunk: Uint8Array) => {
		receivedAny = true;
		hash.update(chunk);
		transferred += chunk.byteLength;
		report();
	};

	report();
	for (let attempt = 0; ; attempt++) {
		let interruption = await downloadAttempt(request, file, onChunk, signal);
		if (interruption == null && total != null && transferred !== total) {
			interruption = new KeplerInstallError('download', `Downloaded ${transferred} of ${total} bytes`, {
				code: 'incomplete',
			});
		}
		if (interruption == null) return hash.digest('base64');
		if (!receivedAny || attempt >= downloadRetries) throw interruption;

		Logger.warn(
			`Kepler download interrupted after ${transferred} of ${total ?? '?'} bytes (${interruption.code ?? 'unknown'}); retrying`,
		);
		try {
			await delay(downloadRetryDelay, undefined, { signal: signal });
		} catch (ex) {
			throw new KeplerInstallError('cancelled', 'Cancelled', { cause: ex });
		}
	}
}

async function downloadAttempt(
	request: (signal: AbortSignal) => Promise<{ body: ReadableStream<Uint8Array>; append: boolean }>,
	file: string,
	onChunk: (chunk: Uint8Array) => void,
	signal: AbortSignal | undefined,
): Promise<KeplerInstallError | undefined> {
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	signal?.addEventListener('abort', onAbort);

	let stalled = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const armStallTimer = () => {
		if (timer != null) {
			clearTimeout(timer);
		}
		timer = setTimeout(() => {
			stalled = true;
			controller.abort();
		}, downloadStallTimeout);
	};

	let out: WriteStream | undefined;
	let writeError: Error | undefined;
	try {
		armStallTimer();
		const { body, append } = await request(controller.signal);

		const stream = createWriteStream(file, { flags: append ? 'a' : 'w' });
		out = stream;
		stream.on('error', ex => {
			writeError = ex;
			controller.abort();
		});

		const reader = body.getReader();
		for (;;) {
			armStallTimer();
			const { done, value } = await reader.read();
			if (done) break;

			const chunk: Uint8Array = value;
			// KEEP: count the chunk once written, before the drain wait — a resume must start after every byte flushed
			const drained = stream.write(chunk);
			onChunk(chunk);
			if (!drained) {
				await once(stream, 'drain', { signal: controller.signal });
			}
		}

		await closeStream(stream);
		return undefined;
	} catch (ex) {
		if (ex instanceof KeplerInstallError || writeError != null || signal?.aborted || out == null) {
			out?.destroy();
		} else {
			try {
				// KEEP: flush what arrived before the drop — the next attempt resumes after the bytes counted
				await closeStream(out);
			} catch (closeEx) {
				writeError = closeEx as Error;
			}
		}
		if (ex instanceof KeplerInstallError) throw ex;
		if (signal?.aborted) throw new KeplerInstallError('cancelled', 'Cancelled', { cause: ex });

		const error = new KeplerInstallError(
			'download',
			stalled ? `Download stalled (no progress for ${downloadStallTimeout}ms)` : 'Download failed',
			{ cause: writeError ?? ex, code: stalled ? 'stalled' : undefined },
		);
		if (writeError != null) throw error;

		return error;
	} finally {
		if (timer != null) {
			clearTimeout(timer);
		}
		signal?.removeEventListener('abort', onAbort);
	}
}

function closeStream(stream: WriteStream): Promise<void> {
	return new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())));
}

function getRangeValidator(headers: Headers): string | undefined {
	const etag = headers.get('etag');
	if (etag != null && !etag.startsWith('W/')) return etag;

	return headers.get('last-modified') ?? undefined;
}

function parseContentRange(value: string | null): { start: number; total: number | undefined } | undefined {
	const match = value != null ? /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(value.trim()) : null;
	if (match == null) return undefined;

	return { start: Number(match[1]), total: match[2] === '*' ? undefined : Number(match[2]) };
}

export function getWindowsSystemToolPath(...relativePath: string[]): string {
	const root = env.SystemRoot;
	if (root) {
		const path = join(root, 'System32', ...relativePath);
		if (existsSync(path)) return path;
	}
	return relativePath.at(-1)!;
}

/** Windows publishes no SHA-512, so the setup's Authenticode signature is checked instead. */
async function verifyAuthenticode(file: string, signal: AbortSignal | undefined): Promise<void> {
	let status: string;
	try {
		// The path goes through the environment, not the command line, so it needs no quoting
		const output = await run(
			getWindowsSystemToolPath('WindowsPowerShell', 'v1.0', 'powershell.exe'),
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				"try { (Get-AuthenticodeSignature -LiteralPath $env:GITLENS_KEPLER_SETUP -ErrorAction Stop).Status } catch { [Console]::Error.WriteLine('error:' + $_.CategoryInfo.Category); exit 1 }",
			],
			'utf8',
			{
				env: { ...getWindowsPowerShellEnv(), GITLENS_KEPLER_SETUP: file },
				timeout: authenticodeTimeout,
				cancellation: signal,
			},
		);
		status = output.trim();
	} catch (ex) {
		if (signal?.aborted) throw new KeplerInstallError('cancelled', 'Cancelled', { cause: ex });

		throw new KeplerInstallError('verify', 'Unable to check the setup signature', {
			cause: ex,
			code: getPowerShellFailureCode(ex),
		});
	}

	if (status !== 'Valid') {
		throw new KeplerInstallError('verify', `The setup signature is not valid (${status})`, {
			// One of PowerShell's `SignatureStatus` names, such as `NotSigned` or `HashMismatch`
			code: /^[A-Za-z]{1,30}$/.test(status) ? `signature:${status}` : 'signature',
		});
	}
}

export function getPowerShellFailureCode(ex: unknown): string | undefined {
	if (!(ex instanceof RunError) || ex instanceof CancelledRunError) return undefined;

	if (typeof ex.code === 'number') {
		const category = /^error:([A-Za-z]{1,40})\s*$/m.exec(ex.stderr)?.[1];
		return `exit:${ex.code}:${category ?? 'other'}`;
	}

	const code = getKeplerInstallFailureCode(ex);
	const syscall = ex.syscall != null ? /^[a-z]{1,20}\b/.exec(ex.syscall)?.[0] : undefined;
	return code != null && syscall != null ? `${code}:${syscall}` : code;
}

function getWindowsPowerShellEnv(): NodeJS.ProcessEnv {
	// VS Code started from PowerShell 7 inherits its `PSModulePath`, whose 7.x modules Windows
	// PowerShell 5.1 can't load — `Get-AuthenticodeSignature` among them. Unset, 5.1 uses its own.
	// Windows environment variable names ignore case, so match it that way
	return Object.fromEntries(Object.entries(env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
}

/**
 * Unzips with `ditto`, which keeps the bundle's symlinks and permissions (a JS unzip would break the
 * app), into `/Applications`, or `~/Applications` when that isn't writable.
 */
async function installMacZip(file: string, tempDir: string): Promise<string> {
	const extractDir = join(tempDir, 'extract');
	await mkdir(extractDir);
	await run('ditto', ['-x', '-k', file, extractDir], 'utf8');

	const app = (await readdir(extractDir)).find(name => name.endsWith('.app'));
	if (app == null) throw new KeplerInstallError('install', 'The download has no app bundle', { code: 'no-app' });

	let applications = '/Applications';
	try {
		await access(applications, constants.W_OK);
	} catch {
		applications = join(homedir(), 'Applications');
		await mkdir(applications, { recursive: true });
	}

	const target = join(applications, app);
	await rm(target, { recursive: true, force: true });
	try {
		await rename(join(extractDir, app), target);
	} catch {
		// A different volume than the temp folder; copy instead, again keeping symlinks and permissions
		await run('ditto', [join(extractDir, app), target], 'utf8');
	}

	// A moved app isn't known to Launch Services until first launched, so the `kepler://` link opened
	// right after installing would find no handler
	try {
		await run(launchServicesRegister, ['-f', target], 'utf8');
	} catch (ex) {
		// The app is installed either way, and registers itself on its first launch
		Logger.warn(`Unable to register ${target} with Launch Services`, ex);
	}
	return target;
}

/**
 * Runs Kepler's NSIS setup silently (`/S`, the flag Kepler's own auto-updater uses). It is one-click
 * and per-user, so it needs no admin rights. Without `--force-run` a silent setup doesn't launch
 * Kepler when done, which is what we want: the caller opens a `kepler://` link next, which launches
 * it. Exit code 0 is success; anything else (usually 2) is a failure, cancellation included — the
 * setup doesn't tell them apart.
 */
async function installWindowsSetup(file: string): Promise<KeplerInstallResult> {
	const code = await run(file, ['/S'], 'utf8', { exitCodeOnly: true });
	if (code !== 0) {
		// Not always a number: a setup that could not be started gives a Node error code, a killed one nothing
		throw new KeplerInstallError('install', `The setup exited with code ${code}`, {
			code: getKeplerInstallFailureCode({ code: code }),
		});
	}

	const installed =
		(await findKeplerRegistryInstallLocation('production')) ??
		getKeplerInstallPaths('production', 'win32', {
			home: homedir(),
			localAppData: env.LOCALAPPDATA,
		}).find(p => existsSync(p));
	if (installed == null) {
		throw new KeplerInstallError('install', 'The setup finished, but Kepler was not found', {
			code: 'not-found',
		});
	}

	await registerWindowsProtocol(installed);
	return { location: installed, version: await getWindowsInstalledVersion(installed) };
}

function getWindowsExecutablePath(installFolder: string): string {
	return join(installFolder, `${getKeplerProductName('production')}.exe`);
}

/** The version of the Kepler in `installFolder`, read off its executable — the setup's URL doesn't carry one. */
async function getWindowsInstalledVersion(installFolder: string): Promise<string | undefined> {
	try {
		const output = await run(
			getWindowsSystemToolPath('WindowsPowerShell', 'v1.0', 'powershell.exe'),
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				'(Get-Item -LiteralPath $env:GITLENS_KEPLER_EXE).VersionInfo.ProductVersion',
			],
			'utf8',
			{
				env: { ...getWindowsPowerShellEnv(), GITLENS_KEPLER_EXE: getWindowsExecutablePath(installFolder) },
				quiet: true,
				timeout: 10_000,
			},
		);
		return parseKeplerVersion(output);
	} catch {
		return undefined;
	}
}

/**
 * Registers Kepler as the `kepler://` handler, as Kepler does on its first launch — which a silent
 * setup skips, so the link opened right after installing would find no handler. Also replaces a
 * handler an earlier uninstall left behind, pointing at a deleted executable.
 */
async function registerWindowsProtocol(installFolder: string): Promise<void> {
	const exe = getWindowsExecutablePath(installFolder);
	try {
		if (!existsSync(exe)) throw new Error(`${exe} not found`);

		const options = { quiet: true, timeout: 10_000 };
		const reg = getWindowsSystemToolPath('reg.exe');
		await run(reg, ['add', keplerWindowsProtocolKey, '/ve', '/d', 'URL:kepler', '/f'], 'utf8', options);
		await run(reg, ['add', keplerWindowsProtocolKey, '/v', 'URL Protocol', '/d', '', '/f'], 'utf8', options);
		await run(
			reg,
			[
				'add',
				`${keplerWindowsProtocolKey}\\shell\\open\\command`,
				'/ve',
				'/d',
				getKeplerWindowsProtocolCommand(exe),
				'/f',
			],
			'utf8',
			options,
		);
	} catch (ex) {
		// Kepler is installed either way, and registers itself on its first launch
		Logger.warn('Unable to register kepler:// links', ex);
	}
}

async function installLinuxAppImage(file: string, options?: KeplerInstallOptions): Promise<KeplerInstallResult> {
	const home = homedir();
	const target = getKeplerAppImagePath(home);
	const staged = `${target}.download`;
	const desktopEntry = getKeplerDesktopEntryPath(home);
	const desktopEntryExisted = existsSync(desktopEntry);
	let registerError: unknown;
	try {
		await mkdir(dirname(target), { recursive: true });
		await copyFile(file, staged);
		await chmod(staged, 0o755);

		throwIfCancelled(options?.signal);
		options?.onProgress?.({ step: 'register' });

		try {
			await mkdir(dirname(desktopEntry), { recursive: true });
			await writeFile(desktopEntry, createKeplerDesktopEntry(target), 'utf8');
		} catch (ex) {
			throw new KeplerInstallError('register', 'Unable to write the Kepler desktop entry', { cause: ex });
		}

		registerError = await setLinuxSchemeHandler();

		await rename(staged, target);
	} catch (ex) {
		await Promise.all([
			rm(staged, { force: true }),
			desktopEntryExisted ? undefined : rm(desktopEntry, { force: true }),
		]).catch(() => undefined);
		throw ex;
	}

	// Refreshes the MIME cache some desktops read; not every distro ships the tool
	try {
		await run('update-desktop-database', [dirname(desktopEntry)], 'utf8', { quiet: true });
	} catch {}

	if (registerError == null) return { location: target };

	Logger.warn('Unable to set Kepler as the kepler:// handler', registerError);
	return { location: target, linksMayNotOpen: true, registerCode: getKeplerInstallFailureCode(registerError) };
}

async function setLinuxSchemeHandler(): Promise<unknown> {
	try {
		await run('xdg-mime', ['default', 'kepler.desktop', 'x-scheme-handler/kepler'], 'utf8', {
			quiet: true,
			timeout: 10_000,
		});
		return undefined;
	} catch (ex) {
		if (!(ex instanceof RunError) || ex.code !== 'ENOENT') return ex;

		try {
			await setSchemeHandlerInMimeApps();
		} catch (fallbackEx) {
			Logger.warn('Unable to set the kepler:// handler in mimeapps.list', fallbackEx);
		}
		return ex;
	}
}

async function setSchemeHandlerInMimeApps(): Promise<void> {
	const configHome = env.XDG_CONFIG_HOME;
	const mimeApps = join(
		configHome && isAbsolute(configHome) ? configHome : join(homedir(), '.config'),
		'mimeapps.list',
	);
	await mkdir(dirname(mimeApps), { recursive: true });

	let text = '';
	try {
		text = await readFile(mimeApps, 'utf8');
	} catch (ex) {
		if ((ex as NodeJS.ErrnoException).code !== 'ENOENT') throw ex;
	}

	// KEEP: write in place — a rename would replace a symlinked file and reset its mode
	await writeFile(mimeApps, setKeplerSchemeHandlerInMimeApps(text), 'utf8');
}
