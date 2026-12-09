import * as assert from 'assert';
import type { TestRepo } from './helpers.js';
import { addCommit, createStash, createTestRepo } from './helpers.js';

suite('GraphSubProvider agent attribution', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
		addCommit(repo.path, 'plain.txt', 'plain', 'Add plain file');
		addCommit(
			repo.path,
			'assisted.txt',
			'assisted',
			'Add assisted file\n\nCo-authored-by: Claude <noreply@anthropic.com>',
		);
		addCommit(repo.path, 'authored.txt', 'authored', 'Add authored file', {
			author: { name: 'Copilot', email: 'copilot@github.com' },
		});
		createStash(repo.path, 'Stash work\n\nCo-authored-by: Claude <noreply@anthropic.com>');
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('a commit row with an agent trailer carries agents, and a plain row has no agents field', async () => {
		const graph = await repo.provider.graph.getGraph(repo.path, undefined);

		const assisted = graph.rows.find(r => r.message.startsWith('Add assisted file'));
		assert.ok(assisted != null, 'precondition: the assisted commit should be walked as a row');
		assert.deepStrictEqual(assisted.agents, [
			{ id: 'claudeCode', label: 'Claude', name: 'Claude', role: 'coauthor' },
		]);

		const authored = graph.rows.find(r => r.message === 'Add authored file');
		assert.ok(authored != null, 'precondition: the authored commit should be walked as a row');
		assert.strictEqual(authored.agents?.length, 1);
		assert.strictEqual(authored.agents[0].id, 'copilot');
		assert.strictEqual(authored.agents[0].role, 'author');

		const plain = graph.rows.find(r => r.message === 'Add plain file');
		assert.ok(plain != null, 'precondition: the plain commit should be walked as a row');
		assert.ok(!('agents' in plain), 'a row without an agent must not carry the field at all');
	});

	test('stash rows are never attributed', async () => {
		const graph = await repo.provider.graph.getGraph(repo.path, undefined);

		const stashRows = graph.rows.filter(r => r.kind === 'stash');
		assert.ok(stashRows.length > 0, 'precondition: the stash should be walked as a row');
		for (const row of stashRows) {
			assert.ok(!('agents' in row), `stash row ${row.sha} must not carry agents`);
		}
	});
});
