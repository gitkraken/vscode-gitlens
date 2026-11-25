import * as assert from 'assert';
import * as sinon from 'sinon';
import type { MessageItem } from 'vscode';
import { ConfigurationTarget, window } from 'vscode';
import { configuration } from '../../../../system/-webview/configuration.js';
import { showHiddenCommits } from '../graphHiddenRefPatterns.js';

type Values = {
	defaultValue?: Record<string, boolean>;
	globalValue?: Record<string, boolean>;
	workspaceValue?: Record<string, boolean>;
};

suite('Graph Show Hidden Commits', () => {
	const sha = 'a'.repeat(40);
	const defaults = { 'refs/agents/*': true, 'refs/prefetch/*': true };

	let sandbox: sinon.SinonSandbox;
	let values: Values;
	let warning: sinon.SinonStub;
	let update: sinon.SinonStub;

	setup(() => {
		sandbox = sinon.createSandbox();
		values = { defaultValue: defaults };
		sandbox.stub(configuration, 'inspect').callsFake(() => ({ key: 'gitlens.hiddenRefPatterns', ...values }));
		sandbox.stub(configuration, 'get').callsFake(() => ({
			...values.defaultValue,
			...values.globalValue,
			...values.workspaceValue,
		}));
		update = sandbox.stub(configuration, 'update').callsFake((_section, value, target) => {
			if (target === ConfigurationTarget.Workspace) {
				values.workspaceValue = value as Record<string, boolean>;
			} else {
				values.globalValue = value as Record<string, boolean>;
			}
			return Promise.resolve();
		});
		warning = sandbox.stub(window, 'showWarningMessage');
	});

	teardown(() => {
		sandbox.restore();
	});

	function confirm(): void {
		warning.callsFake((_message: string, _options: unknown, item: MessageItem) => Promise.resolve(item));
	}

	function createContext(): {
		context: Parameters<typeof showHiddenCommits>[2];
		waits: string[];
		reveals: string[];
		rebuild: (built: boolean) => void;
	} {
		const waits: string[] = [];
		const reveals: string[] = [];
		let rebuild: (built: boolean) => void = () => {};
		const context = {
			waitForRebuild: (key: string) => {
				waits.push(key);
				return new Promise<boolean>(resolve => (rebuild = resolve));
			},
			reveal: (id: string) => {
				reveals.push(id);
				return Promise.resolve();
			},
		};
		return { context: context, waits: waits, reveals: reveals, rebuild: built => rebuild(built) };
	}

	test('cancel writes nothing and reveals nothing', async () => {
		warning.resolves(undefined);
		const { context, waits, reveals } = createContext();

		const shown = await showHiddenCommits(sha, 'refs/agents/*', context);

		assert.strictEqual(shown, false);
		assert.ok(warning.calledOnce);
		assert.ok(update.notCalled);
		assert.deepStrictEqual(waits, []);
		assert.deepStrictEqual(reveals, []);
	});

	test('the confirmation is modal and names the pattern and the user settings', async () => {
		warning.resolves(undefined);

		await showHiddenCommits(sha, 'refs/agents/*', createContext().context);

		const [message, options] = warning.firstCall.args as [string, { modal: boolean; detail: string }];
		assert.ok(message.includes('refs/agents/*'));
		assert.strictEqual(options.modal, true);
		assert.ok(options.detail.includes('your user settings'));
	});

	test('confirm writes the default key as false to user settings', async () => {
		values.globalValue = { 'refs/tool/*': true };
		confirm();

		const shown = await showHiddenCommits(sha, 'refs/agents/*', createContext().context);

		assert.strictEqual(shown, true);
		assert.ok(update.calledOnce);
		assert.deepStrictEqual(update.firstCall.args, [
			'hiddenRefPatterns',
			{ 'refs/tool/*': true, 'refs/agents/*': false },
			ConfigurationTarget.Global,
		]);
	});

	test('confirm writes the raw workspace key as false to the workspace settings', async () => {
		values.workspaceValue = { agents: true, 'refs/other/*': false };
		confirm();

		const shown = await showHiddenCommits(sha, 'refs/agents', createContext().context);

		assert.strictEqual(shown, true);
		const [, options] = warning.firstCall.args as [string, { detail: string }];
		assert.ok(options.detail.includes('.vscode/settings.json'));
		assert.deepStrictEqual(update.firstCall.args, [
			'hiddenRefPatterns',
			{ agents: false, 'refs/other/*': false, 'refs/agents/*': false },
			ConfigurationTarget.Workspace,
		]);
	});

	test('confirm re-reads the settings so a concurrent edit survives the write', async () => {
		warning.callsFake((_message: string, _options: unknown, item: MessageItem) => {
			values.globalValue = { 'refs/tool/*': true };
			return Promise.resolve(item);
		});

		await showHiddenCommits(sha, 'refs/agents/*', createContext().context);

		assert.deepStrictEqual(update.firstCall.args[1], { 'refs/tool/*': true, 'refs/agents/*': false });
	});

	test('nothing to write for a pattern that is no longer enabled', async () => {
		values.globalValue = { 'refs/agents/*': false };

		const shown = await showHiddenCommits(sha, 'refs/agents/*', createContext().context);

		assert.strictEqual(shown, false);
		assert.ok(warning.notCalled);
		assert.ok(update.notCalled);
	});

	test('a failed write reveals nothing', async () => {
		confirm();
		update.rejects(new Error('write failed'));
		const error = sandbox.stub(window, 'showErrorMessage').resolves(undefined);
		const { context, waits, reveals } = createContext();

		const shown = await showHiddenCommits(sha, 'refs/agents/*', context);

		assert.strictEqual(shown, false);
		assert.ok(error.calledOnce);
		assert.deepStrictEqual(waits, []);
		assert.deepStrictEqual(reveals, []);
	});

	test('the reveal waits for the rebuild under the new walk key', async () => {
		confirm();
		const { context, waits, reveals, rebuild } = createContext();

		await showHiddenCommits(sha, 'refs/agents/*', context);
		await Promise.resolve();

		assert.deepStrictEqual(waits, [JSON.stringify(['refs/prefetch/*'])]);
		assert.deepStrictEqual(reveals, []);

		rebuild(true);
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual(reveals, [sha]);
	});

	test('no reveal when the rebuild never lands', async () => {
		confirm();
		const { context, reveals, rebuild } = createContext();

		await showHiddenCommits(sha, 'refs/agents/*', context);
		rebuild(false);
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.deepStrictEqual(reveals, []);
	});
});
