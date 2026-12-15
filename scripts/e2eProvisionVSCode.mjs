import { appendFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const completeMarker = 'is-complete';
const versionDirPattern = /^vscode-[a-z0-9-]+-(?<version>\d+\.\d+\.\d+)$/;

/**
 * @typedef {{ version: string; dir: string }} CachedBuild
 * @typedef {{ version: string; fresh: boolean; reason?: string }} Provisioned
 */

/**
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
	const left = a.split('.').map(Number);
	const right = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) {
		if (left[i] !== right[i]) return left[i] - right[i];
	}
	return 0;
}

/**
 * @param {string} cachePath
 * @returns {CachedBuild[]}
 */
export function cachedBuilds(cachePath) {
	if (!existsSync(cachePath)) return [];

	/** @type {CachedBuild[]} */
	const builds = [];
	for (const entry of readdirSync(cachePath, { withFileTypes: true })) {
		const version = entry.isDirectory() ? versionDirPattern.exec(entry.name)?.groups?.version : undefined;
		if (version == null || !existsSync(path.join(cachePath, entry.name, completeMarker))) continue;

		builds.push({ version: version, dir: path.join(cachePath, entry.name) });
	}
	return builds.sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * @param {{ latest: string | undefined; cachePath: string; download: (version: string) => Promise<unknown>; fromCache?: boolean }} options
 * @returns {Promise<Provisioned>}
 */
export async function provision({ latest, cachePath, download, fromCache = false }) {
	let reason;
	if (!latest) {
		reason = 'the update server did not return the latest stable version';
	} else if (fromCache) {
		reason = `downloading VS Code ${latest} failed`;
	} else {
		try {
			await download(latest);
			return { version: latest, fresh: true };
		} catch (ex) {
			reason = `downloading VS Code ${latest} failed (${ex instanceof Error ? ex.message : String(ex)})`;
		}
	}

	const [cached] = cachedBuilds(cachePath);
	if (cached == null) {
		throw new Error(`No VS Code to test with: ${reason}, and the CI cache holds no earlier build`);
	}
	return { version: cached.version, fresh: false, reason: reason };
}

/**
 * @param {string} cachePath
 * @param {string} version
 */
export function pruneOtherBuilds(cachePath, version) {
	for (const build of cachedBuilds(cachePath)) {
		if (build.version !== version) {
			rmSync(build.dir, { recursive: true, force: true });
		}
	}
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @param {{ cachePath?: string; download?: (version: string, cachePath: string) => Promise<unknown> }} [options]
 * @returns {Promise<number>}
 */
export async function main(argv, env, options = {}) {
	const fromCache = argv.includes('--from-cache');
	const latest = argv[0] || undefined;
	const cachePath = options.cachePath ?? path.resolve('.vscode-test');
	const download =
		options.download ??
		(async (/** @type {string} */ version, /** @type {string} */ cachePath) => {
			const { downloadAndUnzipVSCode } = await import('@vscode/test-electron');
			return downloadAndUnzipVSCode({ version: version, cachePath: cachePath });
		});

	let result;
	try {
		result = await provision({
			latest: latest,
			cachePath: cachePath,
			download: version => download(version, cachePath),
			fromCache: fromCache,
		});
	} catch (ex) {
		console.log(`::error title=E2E editor unavailable::${ex instanceof Error ? ex.message : String(ex)}`);
		return 1;
	}

	if (result.fresh) {
		pruneOtherBuilds(cachePath, result.version);
		console.log(`VS Code ${result.version} (latest stable)`);
	} else {
		const note = `VS Code ${result.version} from the CI cache: ${result.reason}`;
		console.log(`::warning title=E2E editor from cache::${note}`);
		if (env.GITHUB_STEP_SUMMARY) {
			appendFileSync(env.GITHUB_STEP_SUMMARY, `> [!WARNING]\n> ${note}\n\n`);
		}
	}

	if (env.GITHUB_ENV) {
		appendFileSync(env.GITHUB_ENV, `VSCODE_VERSION=${result.version}\n`);
	}
	if (env.GITHUB_OUTPUT) {
		appendFileSync(env.GITHUB_OUTPUT, `fresh=${result.fresh}\n`);
	}
	return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	process.exitCode = await main(process.argv.slice(2), process.env);
}
