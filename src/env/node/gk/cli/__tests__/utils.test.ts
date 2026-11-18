import * as assert from 'node:assert';
import { parseCLIVersions } from '../utils.js';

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
