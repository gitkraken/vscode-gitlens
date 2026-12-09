import * as assert from 'assert';
import { GitCommit, GitCommitIdentity } from '@gitlens/git/models/commit.js';
import { getCoreCommitDetails } from '../commitDetailsWebview.utils.js';

function createCommit(message: string, author = 'Dev', authorEmail = 'dev@example.com'): GitCommit {
	const date = new Date('2026-01-01T00:00:00Z');
	return new GitCommit(
		'/repo',
		'1234567890abcdef1234567890abcdef12345678',
		new GitCommitIdentity(author, authorEmail, date, 'https://example.com/avatar.png'),
		new GitCommitIdentity(author, authorEmail, date, 'https://example.com/avatar.png'),
		message.split('\n')[0],
		[],
		message,
		{ files: [] },
	);
}

suite('getCoreCommitDetails agents Test Suite', () => {
	test('adds agents for a Co-authored-by agent trailer', async () => {
		const details = await getCoreCommitDetails(
			createCommit('Fix thing\n\nBody\n\nCo-authored-by: Claude Opus 5.5 <noreply@anthropic.com>'),
		);

		assert.strictEqual(details.agents?.length, 1);
		assert.strictEqual(details.agents[0].id, 'claudeCode');
		assert.strictEqual(details.agents[0].role, 'coauthor');
		assert.strictEqual(details.agents[0].name, 'Claude Opus 5.5');
	});

	test('omits the agents key for a plain commit', async () => {
		const details = await getCoreCommitDetails(createCommit('Fix thing\n\nBody'));

		assert.strictEqual('agents' in details, false);
	});
});
