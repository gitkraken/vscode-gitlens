import * as assert from 'node:assert';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import * as sinon from 'sinon';
import type { CancellationToken, Progress } from 'vscode';
import { env, window } from 'vscode';
// Side-effect only: `keplerService.ts` pulls in `system/-webview/context.js` for `setContext`, which
// loads `system/-webview/command.js`, whose first load is re-entered through container.ts's dependency
// chain before its `registrableCommands` array exists. Loading container.ts first avoids it.
import '../../../container.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { Container } from '../../../container.js';
import { configuration } from '../../../system/-webview/configuration.js';
import type { KeplerRelease } from '../keplerRelease.js';
import { KeplerService } from '../keplerService.js';

function makeStorage(): Pick<Container['storage'], 'get' | 'store'> {
	const values = new Map<string, unknown>();
	return {
		get: (key: string) => values.get(key),
		store: (key: string, value: unknown) => {
			values.set(key, value);
			return Promise.resolve();
		},
	} as unknown as Pick<Container['storage'], 'get' | 'store'>;
}

function makeContainer(prereleaseOrDebugging: boolean): Container {
	return {
		prereleaseOrDebugging: prereleaseOrDebugging,
		storage: makeStorage(),
		telemetry: { sendEvent: () => {} },
	} as unknown as Container;
}

/** Lets the notification an install ends with, which nothing awaits, report its outcome */
const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// The channel/scheme suites never see an install, so they don't touch the real filesystem
const notInstalled = (): boolean => false;
// Nor do the registry or Launch Services get asked: on a machine with Kepler they would find it
const notLocated = (): Promise<string | undefined> => Promise.resolve(undefined);

suite('KeplerService.channel', () => {
	let sandbox: sinon.SinonSandbox;

	setup(() => {
		sandbox = sinon.createSandbox();
	});

	teardown(() => {
		sandbox.restore();
	});

	test('is production when prereleaseOrDebugging is false, regardless of the setting', () => {
		sandbox.stub(configuration, 'getAny').returns('staging');
		const service = new KeplerService(makeContainer(false), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'production');
	});

	test("whitelists 'staging' when prereleaseOrDebugging is true", () => {
		sandbox.stub(configuration, 'getAny').returns('staging');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'staging');
	});

	test("whitelists 'dev' when prereleaseOrDebugging is true", () => {
		sandbox.stub(configuration, 'getAny').returns('dev');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'dev');
	});

	test("whitelists 'source' when prereleaseOrDebugging is true", () => {
		sandbox.stub(configuration, 'getAny').returns('source');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'source');
	});

	test("maps 'source-debug' to the source channel and scheme", () => {
		sandbox.stub(configuration, 'getAny').returns('source-debug');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'source');
		assert.strictEqual(service.scheme, 'kepler-source://');
		assert.strictEqual(service.debugging, true);
	});

	test("ignores 'source-debug' when prereleaseOrDebugging is false", () => {
		sandbox.stub(configuration, 'getAny').returns('source-debug');
		const service = new KeplerService(makeContainer(false), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'production');
		assert.strictEqual(service.debugging, false);
	});

	test('degrades an unrecognised value to production', () => {
		sandbox.stub(configuration, 'getAny').returns('not-a-real-channel');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'production');
	});

	test('degrades an unset value to production', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'production');
	});

	test('is memoized — the setting is only read once per instance', () => {
		const getAny = sandbox.stub(configuration, 'getAny').returns('dev');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.channel, 'dev');
		assert.strictEqual(service.channel, 'dev');
		assert.strictEqual(getAny.callCount, 1);
	});
});

suite('KeplerService.scheme', () => {
	let sandbox: sinon.SinonSandbox;

	setup(() => {
		sandbox = sinon.createSandbox();
	});

	teardown(() => {
		sandbox.restore();
	});

	test('production channel keeps the bare scheme', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const service = new KeplerService(makeContainer(false), notInstalled, false, notLocated);

		assert.strictEqual(service.scheme, 'kepler://');
	});

	test("'staging' channel takes the slug suffix", () => {
		sandbox.stub(configuration, 'getAny').returns('staging');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.scheme, 'kepler-staging://');
	});

	test("'dev' channel takes the slug suffix", () => {
		sandbox.stub(configuration, 'getAny').returns('dev');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.scheme, 'kepler-dev://');
	});

	test("'source' channel takes the slug suffix", () => {
		sandbox.stub(configuration, 'getAny').returns('source');
		const service = new KeplerService(makeContainer(true), notInstalled, false, notLocated);

		assert.strictEqual(service.scheme, 'kepler-source://');
	});
});

suite('KeplerService.installed', () => {
	let sandbox: sinon.SinonSandbox;

	setup(() => {
		sandbox = sinon.createSandbox();
	});

	teardown(() => {
		sandbox.restore();
	});

	function makeUsageContainer(options: { prereleaseOrDebugging: boolean; alreadyTracked: boolean }): {
		container: Container;
		track: sinon.SinonStub;
		sendEvent: sinon.SinonSpy<unknown[], void>;
	} {
		const track = sandbox.stub().resolves();
		const sendEvent = sandbox.spy((..._args: unknown[]) => {});
		const container = {
			prereleaseOrDebugging: options.prereleaseOrDebugging,
			storage: makeStorage(),
			usage: { isUsed: () => options.alreadyTracked, track: track },
			telemetry: { sendEvent: sendEvent },
		} as unknown as Container;
		return { container: container, track: track, sendEvent: sendEvent };
	}

	test('probes eagerly at construction, for the configured channel', () => {
		sandbox.stub(configuration, 'getAny').returns('staging');
		const probe = sandbox.stub().returns(false);
		const { container } = makeUsageContainer({
			prereleaseOrDebugging: true,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, probe, false, notLocated);

		// Before `installed` is ever read
		assert.strictEqual(probe.callCount, 1);
		assert.deepStrictEqual(probe.firstCall.args, ['staging']);

		assert.strictEqual(service.installed, false);
		assert.strictEqual(probe.callCount, 2);
	});

	test('picks up a Kepler installed after construction, and Install Kepler then installs nothing but says so', async () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const probe = sandbox.stub().returns(false);
		const { container, track, sendEvent } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: false,
		});
		const source = { source: 'welcome' } as const;
		const withProgress = sandbox.spy(window, 'withProgress');
		const showInformationMessage = sandbox.stub(window, 'showInformationMessage').resolves(undefined);

		const service = new KeplerService(container, probe, false, notLocated);
		assert.strictEqual(service.installed, false);

		probe.returns(true);
		assert.strictEqual(service.installed, true);
		assert.deepStrictEqual(track.firstCall.args, ['action:gitlens.kepler.installed:happened']);

		assert.strictEqual(await service.install(source), true);
		await flush();
		assert.strictEqual(withProgress.callCount, 0);
		assert.strictEqual(showInformationMessage.callCount, 1);
		assert.strictEqual(showInformationMessage.firstCall.args[0], 'Kepler is installed.');
		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args),
			[
				['kepler/install/skipped', { reason: 'already-installed' }, source],
				['kepler/install/action', { 'install.id': undefined, action: 'dismiss', after: 'skipped' }, source],
			],
		);
	});

	async function assertCannotInstall(reason: string, channel: string | undefined, remote: boolean): Promise<void> {
		sandbox.stub(configuration, 'getAny').returns(channel);
		const openExternal = sandbox.stub(env, 'openExternal').resolves(true);
		const { container, sendEvent } = makeUsageContainer({ prereleaseOrDebugging: true, alreadyTracked: false });
		const service = new KeplerService(container, notInstalled, remote, notLocated);

		assert.strictEqual(service.canInstall, false);
		assert.strictEqual(service.notInstallableReason, reason);
		assert.strictEqual(await service.install(), false);
		assert.strictEqual(openExternal.callCount, 1);
		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args),
			[['kepler/install/skipped', { reason: reason }, undefined]],
		);
	}

	test('in a remote window, Install Kepler opens the download page and reports why', () =>
		assertCannotInstall('remote', undefined, true));

	test('on a non-production channel, Install Kepler opens the download page and reports why', () =>
		assertCannotInstall('channel', 'staging', false));

	test('where Kepler cannot run at all, Install Kepler reports why and opens nothing', async () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const openExternal = sandbox.stub(env, 'openExternal').resolves(true);
		const { container, sendEvent } = makeUsageContainer({ prereleaseOrDebugging: false, alreadyTracked: false });
		const service = new KeplerService(container, notInstalled, false, notLocated);
		sandbox.stub(service, 'available').value(false);

		assert.strictEqual(service.notInstallableReason, 'unavailable');
		assert.strictEqual(await service.install(), false);
		assert.strictEqual(openExternal.callCount, 0);
		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args),
			[['kepler/install/skipped', { reason: 'unavailable' }, undefined]],
		);
	});

	test('gives no reason where GitLens can install Kepler', function () {
		if (process.platform !== 'linux' && process.platform !== 'darwin' && process.platform !== 'win32') {
			this.skip();
		}

		sandbox.stub(configuration, 'getAny').returns(undefined);
		const { container } = makeUsageContainer({ prereleaseOrDebugging: false, alreadyTracked: false });
		const service = new KeplerService(container, notInstalled, false, notLocated);

		assert.strictEqual(service.notInstallableReason, undefined);
		assert.strictEqual(service.canInstall, true);
	});

	test('does not take a half-installed Kepler for installed while an install runs; a second install joins it', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const probe = sandbox.stub().returns(false);
		const container = {
			prereleaseOrDebugging: false,
			storage: makeStorage(),
			usage: { isUsed: () => false, track: sandbox.stub().resolves() },
			telemetry: { sendEvent: sandbox.spy() },
		} as unknown as Container;
		// The install never finishes within the test; only its in-flight state matters
		sandbox.stub(window, 'withProgress').returns(new Promise(() => {}));

		const service = new KeplerService(container, probe, false, notLocated);
		const first = service.install();

		// The Windows setup creates the install folder long before it registers kepler://
		probe.returns(true);
		assert.strictEqual(service.installed, false);
		assert.strictEqual(service.install(), first);
	});

	test('picks up a Kepler that only the registry or Launch Services knows about, outside the probed folders', async () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: false,
		});
		const located = Promise.resolve('/Users/me/Tools/Kepler.app');
		const locate = sandbox.stub().returns(located);

		const service = new KeplerService(container, () => false, false, locate);
		assert.strictEqual(service.installed, false);
		assert.deepStrictEqual(locate.firstCall.args, ['production']);

		await located;
		assert.strictEqual(service.installed, true);
		assert.deepStrictEqual(track.firstCall.args, ['action:gitlens.kepler.installed:happened']);
	});

	test('tracks the installed usage when Kepler is detected', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, () => true, false, notLocated);

		assert.strictEqual(service.installed, true);
		assert.strictEqual(track.callCount, 1);
		assert.deepStrictEqual(track.firstCall.args, ['action:gitlens.kepler.installed:happened']);
	});

	test('does not track when Kepler is not detected', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, () => false, false, notLocated);

		assert.strictEqual(service.installed, false);
		assert.strictEqual(track.callCount, 0);
	});

	test('does not re-track an install that is already tracked', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: true,
		});

		const service = new KeplerService(container, () => true, false, notLocated);

		assert.strictEqual(service.installed, true);
		assert.strictEqual(track.callCount, 0);
	});

	test("assumes installed under 'source-debug' without probing or tracking", () => {
		sandbox.stub(configuration, 'getAny').returns('source-debug');
		const probe = sandbox.stub().returns(false);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: true,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, probe, false, notLocated);

		assert.strictEqual(service.installed, true);
		assert.strictEqual(probe.callCount, 0);
		assert.strictEqual(track.callCount, 0);
	});

	test("still probes a packaged 'source' build", () => {
		sandbox.stub(configuration, 'getAny').returns('source');
		const probe = sandbox.stub().returns(true);
		const { container } = makeUsageContainer({
			prereleaseOrDebugging: true,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, probe, false, notLocated);

		assert.strictEqual(service.installed, true);
		assert.deepStrictEqual(probe.firstCall.args, ['source']);
	});

	test('is undefined on a remote extension host, the probe is skipped, and nothing is tracked', () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		// Would report installed if it were consulted, to prove the probe genuinely isn't
		const probe = sandbox.stub().returns(true);
		const { container, track } = makeUsageContainer({
			prereleaseOrDebugging: false,
			alreadyTracked: false,
		});

		const service = new KeplerService(container, probe, true, notLocated);

		assert.strictEqual(service.installed, undefined);
		assert.strictEqual(probe.callCount, 0);
		assert.strictEqual(track.callCount, 0);
	});

	test("only a local window reports another window's stopped install; a remote one, on another machine's clock, leaves it", async () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const clock = sandbox.useFakeTimers({ now: 10 * 60_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const stopped = {
			id: 'stopped-install',
			kind: 'windows-setup',
			startedAt: 0,
			step: 'install',
			heartbeatAt: 60_000,
		} as const;

		const remote = makeUsageContainer({ prereleaseOrDebugging: false, alreadyTracked: false });
		await remote.container.storage.store('kepler:installs', { 'other-window': stopped });
		const remoteService = new KeplerService(remote.container, notInstalled, true, notLocated);
		clock.tick(60_000);
		remoteService.dispose();

		assert.strictEqual(remote.sendEvent.callCount, 0);
		assert.deepStrictEqual(remote.container.storage.get('kepler:installs'), { 'other-window': stopped });

		const local = makeUsageContainer({ prereleaseOrDebugging: false, alreadyTracked: false });
		await local.container.storage.store('kepler:installs', { 'other-window': stopped });
		const localService = new KeplerService(local.container, notInstalled, false, notLocated);
		clock.tick(60_000);
		localService.dispose();

		assert.deepStrictEqual(
			local.sendEvent.getCalls().map(c => c.args),
			[
				[
					'kepler/install/abandoned',
					{ 'install.id': 'stopped-install', kind: 'windows-setup', step: 'install', duration: 60_000 },
				],
			],
		);
	});
});

// A real install end to end, with the Linux AppImage because it installs into `HOME` and needs no admin
// rights: a local server stands in for Kepler's CDN and a stub `xdg-mime` for the desktop's registration
suite('KeplerService.install', () => {
	const appImage = Buffer.from('#!/bin/sh\necho kepler\n'.repeat(1024));
	let sandbox: sinon.SinonSandbox;
	let dir: string;
	let server: Server;
	let release: KeplerRelease;
	const originalHome = process.env.HOME;
	const originalPath = process.env.PATH;
	const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;

	suiteSetup(async function () {
		if (process.platform === 'win32') {
			this.skip();
		}

		server = createServer((_req, res) => {
			res.writeHead(200, { 'content-length': appImage.length });
			res.end(appImage);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		release = {
			kind: 'linux-appimage',
			url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/kepler-x64.AppImage`,
			fileName: 'kepler-x64.AppImage',
			version: '0.16.0',
			size: appImage.length,
			sha512: createHash('sha512').update(appImage).digest('base64'),
		};
	});

	suiteTeardown(async () => {
		await new Promise<void>(resolve => (server != null ? server.close(() => resolve()) : resolve()));
	});

	setup(async () => {
		sandbox = sinon.createSandbox();
		dir = await mkdtemp(join(tmpdir(), 'gitlens-kepler-service-'));
		process.env.HOME = join(dir, 'home');
		process.env.XDG_CONFIG_HOME = join(dir, 'config');

		const bin = join(dir, 'bin');
		await mkdir(bin, { recursive: true });
		await stubXdgMime(0);
		process.env.PATH = `${bin}${delimiter}${originalPath}`;
	});

	async function stubXdgMime(exitCode: number): Promise<void> {
		const xdgMime = join(dir, 'bin', 'xdg-mime');
		await writeFile(xdgMime, `#!/bin/sh\nexit ${exitCode}\n`);
		await chmod(xdgMime, 0o755);
	}

	teardown(async () => {
		sandbox.restore();
		process.env.HOME = originalHome;
		process.env.PATH = originalPath;
		if (originalXdgConfigHome == null) {
			delete process.env.XDG_CONFIG_HOME;
		} else {
			process.env.XDG_CONFIG_HOME = originalXdgConfigHome;
		}
		await rm(dir, { recursive: true, force: true });
	});

	test('a Cancel after the point of no return keeps the install but resolves false, quietly', async () => {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>) => {});
		const container = {
			prereleaseOrDebugging: false,
			storage: makeStorage(),
			usage: { isUsed: () => false, track: sandbox.stub().resolves() },
			telemetry: { sendEvent: sendEvent },
		} as unknown as Container;
		const showInformationMessage = sandbox.stub(window, 'showInformationMessage').resolves(undefined);
		const showErrorMessage = sandbox.stub(window, 'showErrorMessage').resolves(undefined);

		// The user clicks Cancel as the last step — registering kepler:// — begins; on Linux nothing
		// checks for a cancel after that
		let cancelled = false;
		const listeners: (() => void)[] = [];
		const token = {
			get isCancellationRequested() {
				return cancelled;
			},
			onCancellationRequested: (listener: () => void) => {
				listeners.push(listener);
				return { dispose: () => {} };
			},
		} as unknown as CancellationToken;
		const progress: Progress<{ message?: string; increment?: number }> = {
			report: value => {
				if (value.message === 'Registering kepler:// links…') {
					cancelled = true;
					for (const listener of listeners) {
						listener();
					}
				}
			},
		};
		sandbox.stub(window, 'withProgress').callsFake((_options, task) => task(progress, token));

		const service = new KeplerService(container, () => false, false, notLocated);
		sandbox.stub(service, 'getRelease').resolves(release);

		assert.strictEqual(await service.install(), false);

		assert.strictEqual(cancelled, true);
		assert.strictEqual(service.installed, true);
		assert.strictEqual(showInformationMessage.callCount, 0);
		assert.strictEqual(showErrorMessage.callCount, 0);
		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args[0]),
			['kepler/install/started', 'kepler/install/completed'],
		);
		assert.strictEqual(sendEvent.lastCall.args[1]?.['cancelled.late'], true);
	});

	function makeInstallService(sendEvent: sinon.SinonSpy, storage = makeStorage()): KeplerService {
		sandbox.stub(configuration, 'getAny').returns(undefined);
		const container = {
			prereleaseOrDebugging: false,
			storage: storage,
			usage: { isUsed: () => false, track: sandbox.stub().resolves() },
			telemetry: { sendEvent: sendEvent },
		} as unknown as Container;
		const token = {
			isCancellationRequested: false,
			onCancellationRequested: () => ({ dispose: () => {} }),
		} as unknown as CancellationToken;
		sandbox.stub(window, 'withProgress').callsFake((_options, task) => task({ report: () => {} }, token));
		return new KeplerService(container, () => false, false, notLocated);
	}

	function assertDuration(value: unknown): void {
		assert.ok(typeof value === 'number' && value >= 0, `expected a duration, got ${String(value)}`);
	}

	test('reports a completed install with its timings and download size, then how its notification was answered', async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		const source = { source: 'settings' } as const;
		sandbox.stub(window, 'showInformationMessage').resolves(undefined);
		const service = makeInstallService(sendEvent);
		sandbox.stub(service, 'getRelease').resolves(release);

		assert.strictEqual(await service.install(source), true);
		await flush();

		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args[0]),
			['kepler/install/started', 'kepler/install/completed', 'kepler/install/action'],
		);
		const { duration, ...completed } = sendEvent.getCall(1).args[1]!;
		assertDuration(duration);
		for (const step of ['download', 'verify', 'install', 'register']) {
			assertDuration(completed[`duration.${step}`]);
			delete completed[`duration.${step}`];
		}
		// The installer kind follows the machine the tests run on, not the release under test
		delete completed.kind;
		const id = sendEvent.getCall(0).args[1]!['install.id'];
		assert.ok(typeof id === 'string' && id.length > 0);
		assert.deepStrictEqual(completed, {
			'install.id': id,
			version: '0.16.0',
			'download.size': appImage.length,
			'download.resumes': undefined,
			'download.restarts': undefined,
			'cancelled.late': undefined,
			'register.code': undefined,
		});
		assert.deepStrictEqual(sendEvent.getCall(2).args.slice(1), [
			{ 'install.id': id, action: 'dismiss', after: 'completed' },
			source,
		]);
	});

	test('warns with Copy Path instead of Open Kepler when the install is kept but kepler:// links may not open', async () => {
		await stubXdgMime(1);
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		const showInformationMessage = sandbox.stub(window, 'showInformationMessage').resolves(undefined);
		const showWarningMessage = sandbox.stub(window, 'showWarningMessage').resolves(undefined);
		const service = makeInstallService(sendEvent);
		sandbox.stub(service, 'getRelease').resolves(release);

		assert.strictEqual(await service.install(), true);
		await flush();

		assert.strictEqual(showInformationMessage.callCount, 0);
		assert.strictEqual(showWarningMessage.callCount, 1);
		const location = join(dir, 'home/.local/share/kepler/kepler.AppImage');
		assert.deepStrictEqual(showWarningMessage.firstCall.args, [
			`Kepler is installed, but kepler:// links may not open on this system. If a link doesn't open Kepler, start it from ${location}.`,
			{ title: 'Copy Path' },
		]);
		assert.strictEqual(service.installed, true);
		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args[0]),
			['kepler/install/started', 'kepler/install/completed', 'kepler/install/action'],
		);
		assert.strictEqual(sendEvent.getCall(1).args[1]!['register.code'], 'exit:1');
		const id = sendEvent.getCall(0).args[1]!['install.id'];
		assert.deepStrictEqual(sendEvent.getCall(2).args[1], {
			'install.id': id,
			action: 'dismiss',
			after: 'completed',
		});
	});

	test('copies the AppImage location when Copy Path is picked on the kepler:// links warning', async () => {
		await stubXdgMime(1);
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		sandbox
			.stub(window, 'showWarningMessage')
			.callsFake((_message: string, ...items: unknown[]) => Promise.resolve(items[0]) as Thenable<undefined>);
		await env.clipboard.writeText('');
		const service = makeInstallService(sendEvent);
		sandbox.stub(service, 'getRelease').resolves(release);

		assert.strictEqual(await service.install(), true);
		await flush();

		const location = join(dir, 'home/.local/share/kepler/kepler.AppImage');
		assert.strictEqual(await env.clipboard.readText(), location);
		const id = sendEvent.getCall(0).args[1]!['install.id'];
		assert.deepStrictEqual(sendEvent.getCall(2).args[1], {
			'install.id': id,
			action: 'copy-path',
			after: 'completed',
		});
	});

	test('reports a failed install with the step, a code for what failed, and the button picked', async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		const showOutputChannel = sandbox.stub(Logger, 'showOutputChannel');
		sandbox
			.stub(window, 'showErrorMessage')
			.callsFake((_message: string, ...items: unknown[]) => Promise.resolve(items[1]) as Thenable<undefined>);
		const service = makeInstallService(sendEvent);
		sandbox.stub(service, 'getRelease').resolves({ ...release, sha512: 'not-the-hash' });

		assert.strictEqual(await service.install(), false);
		await flush();

		assert.deepStrictEqual(
			sendEvent.getCalls().map(c => c.args[0]),
			['kepler/install/started', 'kepler/install/failed', 'kepler/install/action'],
		);
		const failed = sendEvent.getCall(1).args[1]!;
		const id = sendEvent.getCall(0).args[1]!['install.id'];
		assert.ok(typeof id === 'string' && id.length > 0);
		assert.strictEqual(failed['install.id'], id);
		assert.strictEqual(failed['failure.reason'], 'verify');
		assert.strictEqual(failed['failure.code'], 'sha512-mismatch');
		assert.strictEqual(failed['download.size'], appImage.length);
		assertDuration(failed.duration);
		assertDuration(failed['duration.download']);
		assertDuration(failed['duration.verify']);
		assert.strictEqual(failed['duration.install'], undefined);
		assert.deepStrictEqual(sendEvent.getCall(2).args[1], { 'install.id': id, action: 'output', after: 'failed' });
		assert.strictEqual(showOutputChannel.callCount, 1);
	});

	test('offers no download when the install fails because the disk is full', async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		const showOutputChannel = sandbox.stub(Logger, 'showOutputChannel');
		const showErrorMessage = sandbox
			.stub(window, 'showErrorMessage')
			.callsFake((_message: string, ...items: unknown[]) => Promise.resolve(items[0]) as Thenable<undefined>);
		const noSpace = Object.assign(new Error('no space'), { code: 'ENOSPC' });
		sandbox.stub(globalThis, 'fetch').resolves(
			new Response(
				new ReadableStream({
					pull: controller => {
						controller.error(noSpace);
					},
				}),
			),
		);
		const service = makeInstallService(sendEvent);
		sandbox.stub(service, 'getRelease').resolves({ ...release, size: 167_000_000 });

		assert.strictEqual(await service.install(), false);
		await flush();

		assert.strictEqual(sendEvent.getCall(1).args[1]!['failure.code'], 'ENOSPC');
		assert.strictEqual(showErrorMessage.callCount, 1);
		const [message, ...items] = showErrorMessage.firstCall.args as unknown as [string, ...{ title: string }[]];
		assert.strictEqual(
			message,
			'Unable to install Kepler: there is not enough disk space. The download alone needs 167 MB; free up some space and try again.',
		);
		assert.deepStrictEqual(
			items.map(i => i.title),
			['Open Output Channel'],
		);
		assert.strictEqual(sendEvent.getCall(2).args[1]?.action, 'output');
		assert.strictEqual(showOutputChannel.callCount, 1);
	});

	test("flags an install started while another window's is running, and leaves no record of its own once it ends", async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		sandbox.stub(window, 'showErrorMessage').resolves(undefined);
		const storage = makeStorage();
		const otherWindow = { kind: 'linux-appimage', startedAt: Date.now(), heartbeatAt: Date.now() } as const;
		await storage.store('kepler:installs', { 'other-window': otherWindow });
		const service = makeInstallService(sendEvent, storage);
		sandbox.stub(service, 'getRelease').resolves({ ...release, sha512: 'not-the-hash' });

		assert.strictEqual(await service.install(), false);
		service.dispose();

		assert.strictEqual(sendEvent.firstCall.args[0], 'kepler/install/started');
		assert.strictEqual(sendEvent.firstCall.args[1]?.concurrent, true);
		assert.deepStrictEqual(storage.get('kepler:installs'), { 'other-window': otherWindow });
	});

	test('times a download that fails before any of the file arrives', async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		sandbox.stub(window, 'showErrorMessage').resolves(undefined);
		const service = makeInstallService(sendEvent);
		const closed = createServer();
		await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
		const { port } = closed.address() as AddressInfo;
		await new Promise(resolve => closed.close(resolve));
		sandbox
			.stub(service, 'getRelease')
			.resolves({ ...release, url: `http://127.0.0.1:${port}/kepler-x64.AppImage` });

		assert.strictEqual(await service.install(), false);

		const failed = sendEvent.getCall(1).args[1]!;
		assert.strictEqual(failed['failure.reason'], 'download');
		assert.strictEqual(failed['failure.code'], 'ECONNREFUSED');
		assert.strictEqual(failed['download.size'], 0);
		assertDuration(failed['duration.download']);
	});

	test('reports why the release could not be resolved', async () => {
		const sendEvent = sandbox.spy((_event: string, _data?: Record<string, unknown>, _source?: unknown) => {});
		sandbox.stub(window, 'showErrorMessage').resolves(undefined);
		// Stands in for a manifest request the server refuses
		sandbox.stub(globalThis, 'fetch').resolves(new Response(null, { status: 503 }));
		const service = makeInstallService(sendEvent);

		assert.strictEqual(await service.install(), false);

		const failed = sendEvent.getCall(1).args[1]!;
		assert.strictEqual(failed['failure.reason'], 'manifest');
		assert.strictEqual(failed['failure.code'], '503');
	});
});
