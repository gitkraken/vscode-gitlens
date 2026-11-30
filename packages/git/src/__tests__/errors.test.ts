import * as assert from 'assert';
import { BranchError, isIndexLockHeldError, TagError } from '../errors.js';

suite('Git command errors', () => {
	test('BranchError `message` is the English sentence, `localizedMessage` the translated one', () => {
		const ex = new BranchError({ action: 'create', branch: 'main', reason: 'alreadyExists' });
		assert.strictEqual(ex.message, "Unable to create branch 'main' because it already exists");
		assert.strictEqual(ex.localizedMessage, "Unable to create branch 'main' because it already exists");
		assert.strictEqual(String(ex), "BranchError: Unable to create branch 'main' because it already exists");
	});

	test('TagError `message` is the English sentence, `localizedMessage` the translated one', () => {
		const ex = new TagError({ action: 'create', tag: 'v1', reason: 'alreadyExists' });
		assert.strictEqual(ex.message, "Unable to create tag 'v1' because it already exists");
		assert.strictEqual(ex.localizedMessage, "Unable to create tag 'v1' because it already exists");
	});

	test('preserves optional BranchError details', () => {
		assert.strictEqual(new BranchError({}).localizedMessage, 'Unable to perform action on branch');
		assert.strictEqual(
			new BranchError({ branch: 'main' }).localizedMessage,
			"Unable to perform action with branch 'main'",
		);
		assert.strictEqual(new BranchError({ action: 'create' }).localizedMessage, 'Unable to create branch');
	});

	test('preserves optional TagError details', () => {
		assert.strictEqual(new TagError({}).localizedMessage, 'Unable to perform action on tag');
		assert.strictEqual(new TagError({ tag: 'v1' }).localizedMessage, "Unable to perform action with tag 'v1'");
		assert.strictEqual(new TagError({ action: 'create' }).localizedMessage, 'Unable to create tag');
	});

	test('BranchError `message` stays the English sentence even with a gitCommand present', () => {
		const ex = new BranchError({ action: 'delete', branch: 'main', gitCommand: { repoPath: '/repo', args: [] } });
		assert.strictEqual(ex.message, "Unable to delete branch 'main'");
	});
});

suite('isIndexLockHeldError', () => {
	const lockStderr =
		"fatal: Unable to create '/repo/.git/index.lock': File exists.\n\nAnother git process seems to be running";

	test('recognizes git dying on the held lock', () => {
		assert.strictEqual(isIndexLockHeldError({ code: 128, stderr: lockStderr }), true);
		assert.strictEqual(isIndexLockHeldError({ code: '128', stderr: lockStderr }), true);
	});

	test('accepts warning and hint lines git printed before dying', () => {
		const stderr = `warning: refname 'foo' is ambiguous.\nhint: something\n${lockStderr}`;
		assert.strictEqual(isIndexLockHeldError({ code: 128, stderr: stderr }), true);
	});

	test('rejects a hook that printed the same line and failed the run with exit 1', () => {
		assert.strictEqual(isIndexLockHeldError({ code: 1, stderr: lockStderr }), false);
	});

	test('rejects the lock line when it follows other output', () => {
		const stderr = `some output first\n${lockStderr}`;
		assert.strictEqual(isIndexLockHeldError({ code: 128, stderr: stderr }), false);
	});

	test('rejects anything that is not a git lock failure', () => {
		assert.strictEqual(isIndexLockHeldError({ code: 128, stderr: 'fatal: not a git repository' }), false);
		assert.strictEqual(isIndexLockHeldError({ code: 128 }), false);
		assert.strictEqual(isIndexLockHeldError(new Error('boom')), false);
		assert.strictEqual(isIndexLockHeldError(undefined), false);
		assert.strictEqual(isIndexLockHeldError('fatal: Unable to create index.lock: File exists'), false);
	});
});
