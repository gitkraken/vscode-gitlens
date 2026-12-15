import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../e2eBuildStamp.mjs';

const ciRun = { GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1' };
const gitConfig = ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false'];

/** @param {(root: string, stamp: string, verify: (env?: NodeJS.ProcessEnv) => { code: number; output: string }) => Promise<void>} fn */
async function withBuild(fn) {
	const root = await mkdtemp(join(tmpdir(), 'gl-e2e-stamp-'));
	try {
		const git = (/** @type {string[]} */ ...args) => execFileSync('git', [...gitConfig, ...args], { cwd: root });
		git('init', '-q');
		await writeFile(join(root, 'package.json'), JSON.stringify({ version: '19.8.0' }));
		git('add', '.');
		git('commit', '-q', '-m', 'init');
		await mkdir(join(root, 'dist', 'webviews'), { recursive: true });
		await writeFile(join(root, 'dist', 'gitlens.js'), 'built');
		await writeFile(join(root, 'dist', 'webviews', 'graph.js'), 'graph');

		const stamp = join(root, 'out', 'e2e-build.json');
		assert.equal(capture(() => main(['write', stamp], ciRun, root)).code, 0);

		await fn(root, stamp, (env = ciRun) => capture(() => main(['verify', stamp], env, root)));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

/** @param {() => number} fn */
function capture(fn) {
	let output = '';
	const { log, error } = console;
	console.log = console.error = (/** @type {unknown[]} */ ...args) => {
		output += `${args.join(' ')}\n`;
	};
	try {
		return { code: fn(), output: output };
	} finally {
		console.log = log;
		console.error = error;
	}
}

test('the build that was just stamped verifies', () =>
	withBuild(async (_root, stamp, verify) => {
		const { code, output } = verify();
		assert.equal(code, 0, output);
		assert.match(output, /GitLens 19\.8\.0 @ [0-9a-f]{12}, dist\/ 2 files, sha256 [0-9a-f]{12}/);
		const written = JSON.parse(await readFile(stamp, 'utf8'));
		assert.equal(written.runId, '100');
		assert.equal(written.files, 2);
	}));

test('a file changed after the build fails the check', () =>
	withBuild(async (root, _stamp, verify) => {
		await writeFile(join(root, 'dist', 'gitlens.js'), 'rebuilt');
		const { code, output } = verify();
		assert.equal(code, 1);
		assert.match(output, /not the one built in this run/);
		assert.match(output, /dist\/ changed after it was built: 2 files, sha256 \w{12} at build time; 2 files/);
	}));

test('an added file fails the check', () =>
	withBuild(async (root, _stamp, verify) => {
		await writeFile(join(root, 'dist', 'stale.js'), 'old');
		assert.match(verify().output, /2 files, sha256 \w{12} at build time; 3 files/);
	}));

test('a stamp from another run fails the check', () =>
	withBuild(async (_root, _stamp, verify) => {
		const { code, output } = verify({ GITHUB_RUN_ID: '101', GITHUB_RUN_ATTEMPT: '1' });
		assert.equal(code, 1);
		assert.match(output, /written by run 100 attempt 1, but this is run 101 attempt 1/);
	}));

test('a stamp from another attempt of the same run fails the check', () =>
	withBuild(async (_root, _stamp, verify) => {
		assert.match(
			verify({ GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '2' }).output,
			/written by run 100 attempt 1, but this is run 100 attempt 2/,
		);
	}));

test('a renamed file fails the check', () =>
	withBuild(async (root, _stamp, verify) => {
		await rename(join(root, 'dist', 'webviews', 'graph.js'), join(root, 'dist', 'webviews', 'graph2.js'));
		assert.match(verify().output, /2 files, sha256 \w{12} at build time; 2 files, sha256 \w{12} now/);
	}));

test('a CI stamp checked outside CI fails the check', () =>
	withBuild(async (_root, _stamp, verify) => {
		assert.match(verify({}).output, /written by run 100 attempt 1, but this is a local build/);
	}));

test('a new commit or version since the build fails the check', () =>
	withBuild(async (root, _stamp, verify) => {
		await writeFile(join(root, 'package.json'), JSON.stringify({ version: '19.9.0' }));
		execFileSync('git', [...gitConfig, 'commit', '-qam', 'bump'], { cwd: root });
		const { output } = verify();
		assert.match(output, /HEAD is [0-9a-f]{12}, but the bundle was built at [0-9a-f]{12}/);
		assert.match(output, /package\.json is version 19\.9\.0, but the bundle was built as 19\.8\.0/);
	}));

test('a missing dist fails the check and cannot be stamped', () =>
	withBuild(async (root, stamp, verify) => {
		await rm(join(root, 'dist'), { recursive: true });
		assert.match(verify().output, /dist\/ is empty or missing/);
		assert.equal(capture(() => main(['write', stamp], ciRun, root)).code, 1);
	}));

test('a missing stamp fails the check', () =>
	withBuild(async (root, stamp) => {
		await rm(stamp);
		const { code, output } = capture(() => main(['verify', stamp], ciRun, root));
		assert.equal(code, 1);
		assert.match(output, /no build stamp at/);
	}));
