import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cachedBuilds, main, provision, pruneOtherBuilds } from '../e2eProvisionVSCode.mjs';

/**
 * @param {string} cachePath
 * @param {string} name
 * @param {boolean} [complete]
 */
async function addBuild(cachePath, name, complete = true) {
	await mkdir(join(cachePath, name), { recursive: true });
	if (complete) {
		await writeFile(join(cachePath, name, 'is-complete'), '');
	}
}

/** @param {(cachePath: string) => Promise<void>} fn */
async function withCache(fn) {
	const cachePath = await mkdtemp(join(tmpdir(), 'gl-e2e-vscode-'));
	try {
		await fn(cachePath);
	} finally {
		await rm(cachePath, { recursive: true, force: true });
	}
}

test('downloads the latest stable when the update server answers', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		/** @type {string[]} */
		const downloaded = [];
		const result = await provision({
			latest: '1.121.0',
			cachePath: cachePath,
			download: async version => {
				downloaded.push(version);
			},
		});
		assert.deepEqual(result, { version: '1.121.0', fresh: true });
		assert.deepEqual(downloaded, ['1.121.0']);
	}));

test('falls back to the newest complete cached build when the download fails', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.9.0');
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		await addBuild(cachePath, 'vscode-linux-x64-1.121.0', false);
		const result = await provision({
			latest: '1.121.0',
			cachePath: cachePath,
			download: () => Promise.reject(new Error('503 Service Unavailable')),
		});
		assert.equal(result.version, '1.120.0');
		assert.equal(result.fresh, false);
		assert.match(result.reason ?? '', /downloading VS Code 1\.121\.0 failed \(503 Service Unavailable\)/);
	}));

test('falls back to the cache without trying a download when the latest version is unknown', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		let called = false;
		const result = await provision({
			latest: undefined,
			cachePath: cachePath,
			download: async () => {
				called = true;
			},
		});
		assert.equal(called, false);
		assert.equal(result.version, '1.120.0');
		assert.equal(result.fresh, false);
		assert.match(result.reason ?? '', /update server did not return/);
	}));

test('from the cache, uses the newest cached build without trying a download, even of the latest version', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		await addBuild(cachePath, 'vscode-linux-x64-1.121.0');
		let called = false;
		const result = await provision({
			latest: '1.121.0',
			cachePath: cachePath,
			download: async () => {
				called = true;
			},
			fromCache: true,
		});
		assert.equal(called, false);
		assert.deepEqual(result, { version: '1.121.0', fresh: false, reason: 'downloading VS Code 1.121.0 failed' });
	}));

test('fails with both reasons when nothing is cached', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0', false);
		await assert.rejects(
			provision({
				latest: '1.121.0',
				cachePath: cachePath,
				download: () => Promise.reject(new Error('ETIMEDOUT')),
			}),
			/No VS Code to test with: downloading VS Code 1\.121\.0 failed \(ETIMEDOUT\), and the CI cache holds no earlier build/,
		);
	}));

test('a missing cache directory is an empty cache', () => {
	assert.deepEqual(cachedBuilds(join(tmpdir(), 'gl-e2e-vscode-does-not-exist')), []);
});

test('pruning keeps only the provisioned build', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		await addBuild(cachePath, 'vscode-linux-x64-1.121.0');
		await mkdir(join(cachePath, 'user-data'));
		pruneOtherBuilds(cachePath, '1.121.0');
		assert.deepEqual(
			cachedBuilds(cachePath).map(b => b.version),
			['1.121.0'],
		);
		assert.ok(existsSync(join(cachePath, 'user-data')));
	}));

/**
 * @param {string} cachePath
 * @param {string[]} argv
 * @param {(version: string) => Promise<unknown>} download
 */
async function runMain(cachePath, argv, download) {
	const files = { GITHUB_ENV: 'env', GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' };
	/** @type {Record<string, string>} */
	const env = {};
	for (const [name, file] of Object.entries(files)) {
		env[name] = join(cachePath, `${file}.txt`);
		await writeFile(env[name], '');
	}
	const { log } = console;
	console.log = () => {};
	let code;
	try {
		code = await main(argv, env, { cachePath: cachePath, download: download });
	} finally {
		console.log = log;
	}
	return {
		code: code,
		env: await readFile(env.GITHUB_ENV, 'utf8'),
		output: await readFile(env.GITHUB_OUTPUT, 'utf8'),
		summary: await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
	};
}

test('a fresh download pins its version, marks it fresh and writes no note', () =>
	withCache(async cachePath => {
		const result = await runMain(cachePath, ['1.121.0'], async () => {});
		assert.deepEqual(result, { code: 0, env: 'VSCODE_VERSION=1.121.0\n', output: 'fresh=true\n', summary: '' });
	}));

test('a fallback pins the cached version, is not fresh and notes why in the summary', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.120.0');
		const result = await runMain(cachePath, ['1.121.0'], () => Promise.reject(new Error('503')));
		assert.equal(result.code, 0);
		assert.equal(result.env, 'VSCODE_VERSION=1.120.0\n');
		assert.equal(result.output, 'fresh=false\n');
		assert.equal(
			result.summary,
			'> [!WARNING]\n> VS Code 1.120.0 from the CI cache: downloading VS Code 1.121.0 failed (503)\n\n',
		);
	}));

test('nothing to test with fails and pins nothing', () =>
	withCache(async cachePath => {
		const result = await runMain(cachePath, [''], async () => {});
		assert.deepEqual(result, { code: 1, env: '', output: '', summary: '' });
	}));

test('--from-cache pins the cached build, is not fresh and notes it in the summary', () =>
	withCache(async cachePath => {
		await addBuild(cachePath, 'vscode-linux-x64-1.121.0');
		const result = await runMain(cachePath, ['1.121.0', '--from-cache'], () =>
			Promise.reject(new Error('the download must not be tried')),
		);
		assert.deepEqual(result, {
			code: 0,
			env: 'VSCODE_VERSION=1.121.0\n',
			output: 'fresh=false\n',
			summary: '> [!WARNING]\n> VS Code 1.121.0 from the CI cache: downloading VS Code 1.121.0 failed\n\n',
		});
	}));
