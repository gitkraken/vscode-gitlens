import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { basename, dirname, join, resolve, sep } from 'path';
import { pid } from 'process';
import { Uri } from 'vscode';
import { run } from '@gitlens/utils/env/node/exec.js';
import { Logger } from '@gitlens/utils/logger.js';
import { formatLoggableScopeBlock, maybeStartScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import { joinUriPath } from '@gitlens/utils/uri.js';
import { Container } from '../../../../container.js';
import { configuration } from '../../../../system/-webview/configuration.js';
import { loadChunk } from '../../../../system/-webview/loadChunk.js';
import { exists } from '../../../../system/-webview/vscode/uris.js';
import { getPlatform, isWindows } from '../../platform.js';

/**
 * Extracts a zip file to a destination directory using the fflate library.
 * This is a cross-platform alternative to using OS-specific unzip commands.
 *
 * @param zipPath - The path to the zip file to extract
 * @param destPath - The destination directory where files will be extracted
 * @param options - Optional extraction options
 * @param options.filter - Optional filter function to select which files to extract. Return true to extract the file.
 * @throws Error if extraction fails or if path traversal is detected
 */
export async function extractZipFile(
	zipPath: string,
	destPath: string,
	options?: { filter?: (filename: string) => boolean },
): Promise<void> {
	// Dynamically import fflate to avoid bundling it when not needed
	const { unzip } = await loadChunk(() => import(/* webpackChunkName: "lib-unzip" */ 'fflate'));

	// Read the zip file (returns a Buffer, which extends Uint8Array in Node.js)
	const zipData = await readFile(zipPath);

	// Unzip asynchronously (runs in worker thread, doesn't block main thread)
	// Use fflate's built-in filter to avoid decompressing unwanted files
	const filter = options?.filter;
	const unzipped = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
		unzip(
			zipData,
			{
				filter: filter
					? file => {
							// Skip directory entries (they end with /)
							if (file.name.endsWith('/')) return false;
							// Apply user filter
							return filter(file.name);
						}
					: undefined,
			},
			(err, result) => {
				if (err) {
					reject(err);
				} else {
					resolve(result);
				}
			},
		);
	});

	// Extract the files
	for (const [filename, data] of Object.entries(unzipped)) {
		// Skip directory entries (they end with /)
		if (filename.endsWith('/')) continue;

		// Resolve the full path and ensure it's within the destination (prevents path traversal)
		const filePath = resolve(destPath, filename);
		const resolvedDest = resolve(destPath);
		if (!filePath.startsWith(resolvedDest + sep) && filePath !== resolvedDest) {
			throw new Error(`Path traversal detected in zip file: ${filename}`);
		}

		await mkdir(dirname(filePath), { recursive: true });
		await replaceFile(filePath, data, {
			mode: getPlatform() !== 'windows' && (filename === 'gk' || filename.endsWith('/gk')) ? 0o755 : undefined,
		});
	}
}

// KEEP: never write into the existing file; it may be a running `gk` (ETXTBSY on Linux, EBUSY/EPERM on Windows)
export async function replaceFile(filePath: string, data: Uint8Array, options?: { mode?: number }): Promise<void> {
	const tempPath = `${filePath}.${pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;

	try {
		await writeFile(tempPath, data);
		if (options?.mode != null) {
			await chmod(tempPath, options.mode);
		}

		try {
			await rename(tempPath, filePath);
		} catch (ex) {
			if (!isWindows) throw ex;

			await replaceFileByMovingAside(filePath, tempPath, ex);
		}
	} finally {
		await rm(tempPath, { force: true }).catch(() => {});
	}
}

export async function replaceFileByMovingAside(filePath: string, sourcePath: string, reason?: unknown): Promise<void> {
	await removeReplacedFiles(filePath);

	const asidePath = `${sourcePath}.old`;
	try {
		await rename(filePath, asidePath);
	} catch (ex) {
		throw reason ?? ex;
	}

	try {
		await rename(sourcePath, filePath);
	} catch (ex) {
		await rename(asidePath, filePath).catch(() => {});
		throw ex;
	}

	await rm(asidePath, { force: true }).catch(() => {});
}

async function removeReplacedFiles(filePath: string): Promise<void> {
	const dir = dirname(filePath);
	const prefix = `${basename(filePath)}.`;

	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return;
	}

	for (const entry of entries) {
		if (!entry.startsWith(prefix) || !entry.endsWith('.old')) continue;

		await rm(join(dir, entry), { force: true }).catch(() => {});
	}
}

export function getDevCLILocalPath(): string | undefined {
	if (!Container.instance.debugging) return undefined;

	return configuration.get('gitkraken.cli.localPath') ?? undefined;
}

export function getCLIExecutable(cliPath?: string | null): Uri {
	const localPath = getDevCLILocalPath();
	if (localPath != null) return Uri.file(localPath);

	return joinUriPath(
		Uri.file(cliPath ?? Container.instance.context.globalStorageUri.fsPath),
		getPlatform() === 'windows' ? 'gk.exe' : 'gk',
	);
}

const resolvedExecutablesCache = new PromiseCache<string, Uri | undefined>({ capacity: 10 });

export function clearResolvedCLIExecutableCache(): void {
	resolvedExecutablesCache.clear();
}

export function resolveCLIExecutable(cliPath?: string | null): Promise<Uri | undefined> {
	const uri = getCLIExecutable(cliPath);
	return resolvedExecutablesCache.getOrCreate(uri.toString(), async cacheable => {
		if (await exists(uri)) return uri;

		cacheable.invalidate();
		return undefined;
	});
}

/**
 * Resolves the effective "insiders CLI" enabled state. When the setting is unset (`null`), it is
 * auto-enabled in pre-release and debugging builds; an explicit `true`/`false` always wins.
 */
export function isInsidersCLIEnabled(): boolean {
	return configuration.get('gitkraken.cli.insiders.enabled') ?? Container.instance.prereleaseOrDebugging;
}

export async function runCLICommand(args: string[], options?: { cwd?: string; timeout?: number }): Promise<string> {
	const cwd = options?.cwd ?? Container.instance.context.globalStorageUri.fsPath;

	// Centrally inject --insiders for all CLI commands when insiders is enabled
	if (isInsidersCLIEnabled()) {
		args = [...args, '--insiders'];
	}

	const command = (await resolveCLIExecutable(cwd))?.fsPath;
	using scope = maybeStartScopedLogger(
		`${command} ${args[0] === 'auth' ? '[auth]' : args.join(' ')}`,
		{ level: 'trace' },
		{ scopeLabel: 'CLI' },
	);

	if (command == null) {
		scope?.setFailed('CLI is not installed');
		throw new Error('CLI is not installed');
	}

	// await is needed for the scope to be properly disposed
	return await run(command, args, 'utf8', { cwd: cwd, timeout: options?.timeout });
}

const CLIVersionOutputs = {
	// SEE: gitkraken/gkcli#1153 — proxies < 3.1.69 print "CLI Core: <core JSON>" for `version --json`
	core: /CLI Core: (?:\{.*?"version"\s*:\s*")?(\d+\.\d+\.\d+(?:-[^\s"]+)?)(?![\w.-])/,
	installer: /CLI Installer: (\d+\.\d+\.\d+(?:-\S+)?)(?![\w.-])/,
	leadingSemver: /^\s*(\d+\.\d+\.\d+(?:-[^\s"]+)?)(?![\w.-])/,
} as const;

export function parseCLIVersions(output: string): { core: string; proxy: string } | undefined {
	let coreMatch: string | undefined;
	let installerMatch: string | undefined;

	let json: unknown;
	try {
		json = JSON.parse(output.trim());
	} catch {
		json = undefined;
	}

	if (json != null && typeof json === 'object' && !Array.isArray(json)) {
		const { version, installer } = json as { version?: unknown; installer?: unknown };
		coreMatch = typeof version === 'string' ? version.match(CLIVersionOutputs.leadingSemver)?.[1] : undefined;
		installerMatch =
			typeof installer === 'string' ? installer.match(CLIVersionOutputs.leadingSemver)?.[1] : undefined;
	} else {
		coreMatch = output.match(CLIVersionOutputs.core)?.[1];
		installerMatch = output.match(CLIVersionOutputs.installer)?.[1];
	}

	// KEEP: only a lone core version stands in for both (single binary); an installer-only report says nothing about the core
	if (coreMatch == null) return undefined;

	return { core: coreMatch, proxy: installerMatch ?? coreMatch };
}

export async function getCLIVersions(cliPath?: string): Promise<{ proxy: string; core: string } | undefined> {
	try {
		const output = await runCLICommand(['version', '--json'], cliPath ? { cwd: cliPath } : undefined);
		const versions = parseCLIVersions(output);
		if (versions == null) {
			Logger.warn(`${formatLoggableScopeBlock('CLI')} Unexpected CLI version output: ${output}`);
		}

		return versions;
	} catch (ex) {
		if (ex instanceof Error && ex.message.includes('CLI is not installed')) {
			return undefined;
		}

		debugger;
		throw ex;
	}
}

export function isLockedBinaryError(ex: unknown): boolean {
	const code = (ex as NodeJS.ErrnoException | null | undefined)?.code;
	if (code === 'ETXTBSY') return true;
	if (!isWindows) return false;

	return code === 'EBUSY' || code === 'EPERM';
}
