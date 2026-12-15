import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const rootDir = path.resolve(import.meta.dirname, '..');

/**
 * @typedef {{
 *   commit: string;
 *   version: string;
 *   runId: string | null;
 *   runAttempt: string | null;
 *   files: number;
 *   digest: string;
 * }} BuildStamp
 */

/**
 * @param {string} dir
 * @returns {{ files: number; digest: string }}
 */
export function digestDir(dir) {
	/** @type {string[]} */
	const files = [];
	/** @param {string} current */
	function walk(current) {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				files.push(path.relative(dir, full).split(path.sep).join('/'));
			}
		}
	}

	if (existsSync(dir)) {
		walk(dir);
	}
	files.sort();

	const hash = createHash('sha256');
	for (const file of files) {
		const content = createHash('sha256')
			.update(readFileSync(path.join(dir, file)))
			.digest('hex');
		hash.update(`${file}\0${content}\n`);
	}
	return { files: files.length, digest: hash.digest('hex') };
}

/**
 * @param {string} root
 * @param {NodeJS.ProcessEnv} env
 * @returns {BuildStamp}
 */
export function describeBuild(root, env) {
	const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
	const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
	return {
		commit: commit,
		version: version,
		runId: env.GITHUB_RUN_ID ?? null,
		runAttempt: env.GITHUB_RUN_ATTEMPT ?? null,
		...digestDir(path.join(root, 'dist')),
	};
}

/**
 * @param {BuildStamp} stamp
 * @param {BuildStamp} current
 * @returns {string[]}
 */
export function compareBuild(stamp, current) {
	/** @type {string[]} */
	const problems = [];
	if (stamp.runId !== current.runId || stamp.runAttempt !== current.runAttempt) {
		problems.push(
			`the stamp was written by ${describeRun(stamp)}, but this is ${describeRun(current)} — the bundle was not built in this run`,
		);
	}
	if (stamp.commit !== current.commit) {
		problems.push(
			`HEAD is ${current.commit.slice(0, 12)}, but the bundle was built at ${stamp.commit.slice(0, 12)}`,
		);
	}
	if (stamp.version !== current.version) {
		problems.push(`package.json is version ${current.version}, but the bundle was built as ${stamp.version}`);
	}
	if (current.files === 0) {
		problems.push('dist/ is empty or missing — nothing to test');
	} else if (stamp.digest !== current.digest || stamp.files !== current.files) {
		problems.push(
			`dist/ changed after it was built: ${stamp.files} files, sha256 ${stamp.digest.slice(0, 12)} at build time; ${current.files} files, sha256 ${current.digest.slice(0, 12)} now`,
		);
	}
	return problems;
}

/** @param {BuildStamp} build */
function describeRun(build) {
	return build.runId == null ? 'a local build' : `run ${build.runId} attempt ${build.runAttempt}`;
}

/** @param {BuildStamp} build */
export function formatBuild(build) {
	return `GitLens ${build.version} @ ${build.commit.slice(0, 12)}, dist/ ${build.files} files, sha256 ${build.digest.slice(0, 12)}`;
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
export function main(argv, env, root = rootDir) {
	const [command, stampPath = path.join(root, 'out', 'e2e-build.json')] = argv;
	const current = describeBuild(root, env);

	if (command === 'write') {
		if (current.files === 0) {
			console.error(`E2E build stamp: ${path.join(root, 'dist')} is empty or missing — run the build first`);
			return 1;
		}

		mkdirSync(path.dirname(stampPath), { recursive: true });
		writeFileSync(stampPath, `${JSON.stringify(current, undefined, '\t')}\n`);
		console.log(`Built for E2E: ${formatBuild(current)}`);
		if (env.GITHUB_STEP_SUMMARY) {
			appendFileSync(env.GITHUB_STEP_SUMMARY, `Bundle under test: ${formatBuild(current)}\n\n`);
		}
		return 0;
	}

	if (command === 'verify') {
		if (!existsSync(stampPath)) {
			console.error(
				`E2E build check failed: no build stamp at ${stampPath} — run \`node scripts/e2eBuildStamp.mjs write\` right after \`pnpm run bundle:e2e\``,
			);
			return 1;
		}

		/** @type {BuildStamp} */
		const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
		const problems = compareBuild(stamp, current);
		if (problems.length) {
			console.error(
				`E2E build check failed: the bundle under test is not the one built in this run\n${problems.map(p => `  - ${p}`).join('\n')}`,
			);
			return 1;
		}

		console.log(`E2E build check: ${formatBuild(current)}`);
		return 0;
	}

	console.error('Usage: node scripts/e2eBuildStamp.mjs <write|verify> [stamp path]');
	return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	process.exitCode = main(process.argv.slice(2), process.env);
}
