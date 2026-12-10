import * as assert from 'node:assert';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import { Uri } from 'vscode';
import { Container } from '../../../../../container.js';
import {
	clearResolvedCLIExecutableCache,
	isLockedBinaryError,
	parseCLIVersions,
	replaceFile,
	replaceFileByMovingAside,
	resolveCLIExecutable,
} from '../utils.js';

suite('parseCLIVersions', () => {
	test('parses proxy >= 3.1.69 JSON with installer', () => {
		const output = '{"version":"3.1.78","composeTools":"1.2.3","installer":"3.1.77"}\n';
		assert.deepStrictEqual(parseCLIVersions(output), { core: '3.1.78', proxy: '3.1.77' });
	});

	test('uses the single version for both core and proxy (TS binary)', () => {
		assert.deepStrictEqual(parseCLIVersions('{"version":"4.0.0"}'), { core: '4.0.0', proxy: '4.0.0' });
	});

	test('parses pre-3.1.69 proxy output with JSON after the Core label', () => {
		const output = 'CLI Core: {"version":"3.1.80","composeTools":"x"}\nCLI Installer: 3.1.60\n';
		assert.deepStrictEqual(parseCLIVersions(output), { core: '3.1.80', proxy: '3.1.60' });
	});

	test('parses labelled text with a plain semver core', () => {
		assert.deepStrictEqual(parseCLIVersions('CLI Core: 3.1.80\nCLI Installer: 3.1.60'), {
			core: '3.1.80',
			proxy: '3.1.60',
		});
	});

	test('keeps prerelease versions in JSON form', () => {
		const output = '{"version":"3.1.70-rc.2","installer":"3.1.69-beta.1"}';
		assert.deepStrictEqual(parseCLIVersions(output), { core: '3.1.70-rc.2', proxy: '3.1.69-beta.1' });
	});

	test('keeps prerelease versions in text forms', () => {
		assert.deepStrictEqual(
			parseCLIVersions('CLI Core: {"version":"3.1.70-rc.2","composeTools":"x"}\nCLI Installer: 3.1.60-rc.1'),
			{ core: '3.1.70-rc.2', proxy: '3.1.60-rc.1' },
		);
		assert.deepStrictEqual(parseCLIVersions('CLI Core: 3.1.70-rc.2\nCLI Installer: 3.1.60'), {
			core: '3.1.70-rc.2',
			proxy: '3.1.60',
		});
	});

	test('extracts the leading semver from multi-line text in JSON .version', () => {
		const output = JSON.stringify({ version: '3.1.65\nsomething else', installer: '3.1.70' });
		assert.deepStrictEqual(parseCLIVersions(output), { core: '3.1.65', proxy: '3.1.70' });
	});

	test('returns undefined when only the installer version is reported', () => {
		assert.strictEqual(parseCLIVersions('{"installer":"3.1.70"}'), undefined);
		assert.strictEqual(parseCLIVersions('CLI Installer: 3.1.60\n'), undefined);
	});

	test('rejects versions that run into other characters', () => {
		assert.strictEqual(parseCLIVersions('{"version":"999.999.999unreadable"}'), undefined);
		assert.strictEqual(parseCLIVersions('{"version":"3.1.63-"}'), undefined);
		assert.strictEqual(parseCLIVersions('CLI Core: 3.1.80.1\nCLI Installer: 3.1.60'), undefined);
	});

	test('returns undefined for unreadable output', () => {
		assert.strictEqual(parseCLIVersions(''), undefined);
		assert.strictEqual(parseCLIVersions('garbage'), undefined);
		assert.strictEqual(parseCLIVersions('{"version":"not a version"}'), undefined);
		assert.strictEqual(parseCLIVersions('["3.1.70"]'), undefined);
	});
});

suite('resolveCLIExecutable', () => {
	let sandbox: sinon.SinonSandbox;
	let dir: string;

	setup(async () => {
		sandbox = sinon.createSandbox();
		sandbox.stub(Container, 'instance').get(() => ({ debugging: false }));
		dir = await mkdtemp(join(tmpdir(), 'gl-cli-resolve-'));
		clearResolvedCLIExecutableCache();
	});

	teardown(async () => {
		clearResolvedCLIExecutableCache();
		sandbox.restore();
		await rm(dir, { recursive: true, force: true });
	});

	test('does not retain a missing binary, so a later lookup finds it once installed', async () => {
		assert.strictEqual(await resolveCLIExecutable(dir), undefined);

		const binary = join(dir, process.platform === 'win32' ? 'gk.exe' : 'gk');
		await writeFile(binary, 'bin');

		assert.strictEqual((await resolveCLIExecutable(dir))?.toString(), Uri.file(binary).toString());
	});
});

suite('replaceFile', () => {
	let dir: string;

	setup(async () => {
		dir = await mkdtemp(join(tmpdir(), 'gl-cli-replace-'));
	});

	teardown(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test('replaces an existing file and leaves no temp files behind', async () => {
		const target = join(dir, 'gk');
		await writeFile(target, 'old');

		await replaceFile(target, new TextEncoder().encode('new'));

		assert.strictEqual(await readFile(target, 'utf8'), 'new');
		assert.deepStrictEqual(await readdir(dir), ['gk']);
	});

	test('creates the file when it does not exist', async () => {
		const target = join(dir, 'gk');

		await replaceFile(target, new TextEncoder().encode('new'));

		assert.strictEqual(await readFile(target, 'utf8'), 'new');
	});

	test('applies the mode to the replaced file', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}

		const target = join(dir, 'gk');
		await writeFile(target, 'old', { mode: 0o644 });

		await replaceFile(target, new TextEncoder().encode('new'), { mode: 0o755 });

		assert.strictEqual((await stat(target)).mode & 0o777, 0o755);
	});
});

suite('replaceFileByMovingAside', () => {
	let dir: string;

	setup(async () => {
		dir = await mkdtemp(join(tmpdir(), 'gl-cli-aside-'));
	});

	teardown(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test('swaps in the new file and removes the moved-aside and stale files', async () => {
		const target = join(dir, 'gk.exe');
		const source = join(dir, 'gk.exe.1.tmp');
		await writeFile(target, 'old');
		await writeFile(source, 'new');
		await writeFile(join(dir, 'gk.exe.0.tmp.old'), 'stale');

		await replaceFileByMovingAside(target, source);

		assert.strictEqual(await readFile(target, 'utf8'), 'new');
		assert.deepStrictEqual(await readdir(dir), ['gk.exe']);
	});

	test('restores the original file when the new one cannot be moved into place', async () => {
		const target = join(dir, 'gk.exe');
		await writeFile(target, 'old');

		await assert.rejects(replaceFileByMovingAside(target, join(dir, 'gk.exe.missing.tmp')));

		assert.strictEqual(await readFile(target, 'utf8'), 'old');
		assert.deepStrictEqual(await readdir(dir), ['gk.exe']);
	});

	test('rethrows the original failure when the existing file cannot be moved aside', async () => {
		const reason = new Error('locked');

		await assert.rejects(
			replaceFileByMovingAside(join(dir, 'gk.exe'), join(dir, 'gk.exe.1.tmp'), reason),
			error => error === reason,
		);
	});
});

suite('isLockedBinaryError', () => {
	test('treats ETXTBSY as locked on every platform', () => {
		assert.strictEqual(isLockedBinaryError(Object.assign(new Error('busy'), { code: 'ETXTBSY' })), true);
	});

	test('does not treat other errors as locked', () => {
		assert.strictEqual(isLockedBinaryError(Object.assign(new Error('missing'), { code: 'ENOENT' })), false);
		assert.strictEqual(isLockedBinaryError(undefined), false);
	});
});
