import * as assert from 'node:assert';
import '../../../container.js';
import * as sinon from 'sinon';
import { window } from 'vscode';
import { GitRemote } from '@gitlens/git/models/remote.js';
import type { GlRepository } from '../../models/repository.js';
import { edit } from '../remote.js';

suite('edit remote action', () => {
	let sandbox: sinon.SinonSandbox;
	let input: sinon.SinonStub;
	let update: sinon.SinonStub;
	let repo: GlRepository;
	const fetchUrl = 'https://example.com/old.git';
	const remote = new GitRemote('/repo', 'origin', 'https', 'example.com', 'old', [
		{ type: 'fetch', url: fetchUrl },
		{ type: 'push', url: 'git@example.com:push.git' },
	]);

	setup(() => {
		sandbox = sinon.createSandbox();
		input = sandbox.stub(window, 'showInputBox');
		update = sandbox.stub().resolves();
		repo = { git: { remotes: { setRemoteUrl: update } } } as unknown as GlRepository;
	});

	teardown(() => sandbox.restore());

	test('prefills the URL and updates the selected remote', async () => {
		input.resolves('  git@example.com:new.git  ');
		await edit(repo, remote);
		assert.strictEqual(input.firstCall.args[0].value, fetchUrl);
		sinon.assert.calledOnceWithExactly(update, 'origin', 'git@example.com:new.git');
	});

	test('cancelling or keeping the same URL leaves the remote unchanged', async () => {
		for (const value of [undefined, '', '   ', fetchUrl, ` ${fetchUrl} `]) {
			input.resolves(value);
			await edit(repo, remote);
		}
		sinon.assert.notCalled(update);
	});

	test('does not offer editing for a read-only provider', async () => {
		await edit({ git: { remotes: {} } } as unknown as GlRepository, remote);
		sinon.assert.notCalled(input);
	});

	test('rejects an empty URL in the input box', async () => {
		input.resolves(undefined);
		await edit(repo, remote);
		const validate = input.firstCall.args[0].validateInput as (value: string) => string | undefined;
		assert.ok(validate('  '));
		assert.strictEqual(validate('/path with spaces/repo.git'), undefined);
	});

	test('reports a failed update without an unhandled rejection', async () => {
		input.resolves('https://example.com/new.git');
		update.rejects(new Error('remote no longer exists'));
		const showError = sandbox.stub(window, 'showErrorMessage').resolves();
		await edit(repo, remote);
		sinon.assert.calledOnce(showError);
	});
});
