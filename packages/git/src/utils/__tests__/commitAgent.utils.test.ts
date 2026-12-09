import * as assert from 'assert';
import type { CommitAgentIdentity } from '../commitAgent.utils.js';
import { getCommitAgents } from '../commitAgent.utils.js';

const human: CommitAgentIdentity = { name: 'Keith Daulton', email: 'keith@example.com' };

function ids(
	author: CommitAgentIdentity,
	committer?: CommitAgentIdentity,
	message?: string,
): { id: string; role: string }[] {
	return getCommitAgents(author, committer, message).map(a => ({ id: a.id, role: a.role }));
}

function viaAuthor(name: string, email: string): string | undefined {
	return getCommitAgents({ name: name, email: email }, undefined, undefined)[0]?.id;
}

suite('Commit Agent Utils Test Suite', () => {
	suite('author identities', () => {
		const cases: [string, string, string][] = [
			['Claude', 'noreply@anthropic.com', 'claudeCode'],
			['Codex', 'noreply@openai.com', 'codex'],
			['OpenAI Codex', 'codex@openai.com', 'codex'],
			['Codex', '267193182+codex@users.noreply.github.com', 'codex'],
			[
				'chatgpt-codex-connector[bot]',
				'199175422+chatgpt-codex-connector[bot]@users.noreply.github.com',
				'codex',
			],
			['Copilot', 'copilot@github.com', 'copilot'],
			['Copilot', '198982749+Copilot@users.noreply.github.com', 'copilot'],
			['Copilot', '175728472+Copilot@users.noreply.github.com', 'copilot'],
			['copilot-swe-agent[bot]', 'copilot-swe-agent[bot]@users.noreply.github.com', 'copilot'],
			['Cursor Agent', 'cursoragent@cursor.com', 'cursor'],
			['cursoragent', '199161495+cursoragent@users.noreply.github.com', 'cursor'],
			['Augment Code', 'code@augmentcode.com', 'augment'],
			['Augment Agent', 'noreply@augmentcode.com', 'augment'],
			['Amp', 'amp@ampcode.com', 'amp'],
			['Antigravity', 'antigravity@google.com', 'antigravity'],
			['Antigravity', 'noreply@antigravity.dev', 'antigravity'],
			['antigravity-google-bot', '358880572+antigravity-google-bot@users.noreply.github.com', 'antigravity'],
			['Antigravity (Gemini 4 Neon)', 'noreply@google.com', 'antigravity'],
			['aider (gpt-4o)', 'aider@aider.chat', 'aider'],
			['Ona', 'no-reply@ona.com', 'ona'],
			['Kiro (claude-opus-5.5)', 'noreply@kiro.dev', 'kiro'],
			['Kiro Agent', '244629292+kiro-agent@users.noreply.github.com', 'kiro'],
			['TRAE CLI', 'traecli@bytedance.com', 'trae'],
			['Trae Solo Agent', 'solo-agent@trae.ai', 'trae'],
			['Cascade', 'cascade@windsurf.com', 'windsurf'],
			['Cascade (Windsurf)', 'noreply@windsurf.com', 'windsurf'],
			['google-labs-jules[bot]', '161369871+google-labs-jules[bot]@users.noreply.github.com', 'jules'],
			['Devin AI', '158243242+devin-ai-integration[bot]@users.noreply.github.com', 'devin'],
			['opencode-agent[bot]', 'opencode-agent[bot]@users.noreply.github.com', 'opencode'],
			['opencode', '219766164+opencode-agent[bot]@users.noreply.github.com', 'opencode'],
			['OpenCode', 'noreply@opencode.ai', 'opencode'],
			['OpenCode', 'opencode@opencode.ai', 'opencode'],
		];

		for (const [name, email, id] of cases) {
			test(`${id}: ${name} <${email}>`, () => {
				assert.strictEqual(viaAuthor(name, email), id);
			});
		}

		test('matches email case-insensitively and trimmed', () => {
			assert.strictEqual(viaAuthor('Claude', '  NoReply@Anthropic.com '), 'claudeCode');
		});

		test('aider name suffix matches any email', () => {
			assert.deepStrictEqual(
				getCommitAgents({ name: 'Keith Daulton (aider)', email: 'keith@example.com' }, undefined, undefined),
				[{ id: 'aider', label: 'Aider', name: 'Aider', role: 'author' }],
			);
			assert.deepStrictEqual(ids(human, { name: 'Keith (AIDER)', email: 'keith@example.com' }), [
				{ id: 'aider', role: 'committer' },
			]);
		});
	});

	suite('not agents', () => {
		const cases: [string | undefined, string][] = [
			['dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com'],
			['github-actions[bot]', '41898282+github-actions[bot]@users.noreply.github.com'],
			['Claude', 'x+claude@company.com'],
			['AI', 'AI@users.noreply.github.com'],
			['Gemini', 'gemini-ai@google.com'],
			['Grok Bot', 'grok-bot@noreply.invalid'],
			['pi (glm)', 'noreply@z.ai'],
			['Some Tool', 'noreply@google.com'],
			[undefined, 'noreply@google.com'],
			['GitHub', 'noreply@github.com'],
		];

		for (const [name, email] of cases) {
			test(`${name} <${email}>`, () => {
				assert.deepStrictEqual(getCommitAgents({ name: name, email: email }, undefined, undefined), []);
			});
		}

		test('undefined identity fields', () => {
			assert.deepStrictEqual(getCommitAgents({ name: undefined, email: undefined }, undefined, undefined), []);
		});

		test('a coauthor trailer with a non-agent email', () => {
			assert.deepStrictEqual(ids(human, human, 'msg\n\nCo-authored-by: Bob <bob@example.com>'), []);
		});
	});

	suite('trailers', () => {
		test('handles Co-Authored-By casing', () => {
			assert.deepStrictEqual(ids(human, undefined, 'Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'), [
				{ id: 'claudeCode', role: 'coauthor' },
			]);
			assert.deepStrictEqual(ids(human, undefined, 'Fix\n\nCO-AUTHORED-BY: Claude <noreply@anthropic.com>'), [
				{ id: 'claudeCode', role: 'coauthor' },
			]);
		});

		test('tolerates a missing closing >', () => {
			assert.deepStrictEqual(ids(human, undefined, 'Fix\n\nCo-authored-by: Claude <noreply@anthropic.com'), [
				{ id: 'claudeCode', role: 'coauthor' },
			]);
		});

		test('decodes HTML-escaped brackets', () => {
			assert.deepStrictEqual(
				ids(human, undefined, 'Fix\n\nCo-authored-by: Claude &lt;noreply@anthropic.com&gt;'),
				[{ id: 'claudeCode', role: 'coauthor' }],
			);
		});

		test('skips a trailer without an email', () => {
			assert.deepStrictEqual(ids(human, undefined, 'Fix\n\nCo-authored-by: Claude'), []);
		});

		test('ignores trailers in a non-last paragraph', () => {
			assert.deepStrictEqual(
				ids(human, undefined, 'Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>\n\nMore text here'),
				[],
			);
		});

		test('ignores trailing whitespace after the last paragraph', () => {
			assert.deepStrictEqual(
				ids(human, undefined, 'Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>\n\n  \n'),
				[{ id: 'claudeCode', role: 'coauthor' }],
			);
		});

		test('supports CRLF line endings', () => {
			assert.deepStrictEqual(
				ids(
					human,
					undefined,
					'Fix\r\n\r\nCo-authored-by: Claude <noreply@anthropic.com>\r\nCo-authored-by: Codex <noreply@openai.com>',
				),
				[
					{ id: 'claudeCode', role: 'coauthor' },
					{ id: 'codex', role: 'coauthor' },
				],
			);
		});

		test('keeps trailer order for multiple agents', () => {
			const message =
				'Fix\n\nCo-authored-by: Cursor <cursoragent@cursor.com>\nCo-authored-by: Bob <bob@example.com>\nCo-authored-by: Claude <noreply@anthropic.com>';
			assert.deepStrictEqual(ids(human, undefined, message), [
				{ id: 'cursor', role: 'coauthor' },
				{ id: 'claudeCode', role: 'coauthor' },
			]);
		});

		test('orders author, then coauthors, then committer-only', () => {
			const message = 'Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>';
			assert.deepStrictEqual(
				ids(
					{ name: 'Codex', email: 'noreply@openai.com' },
					{ name: 'Cursor Agent', email: 'cursoragent@cursor.com' },
					message,
				),
				[
					{ id: 'codex', role: 'author' },
					{ id: 'claudeCode', role: 'coauthor' },
					{ id: 'cursor', role: 'committer' },
				],
			);
		});

		test('collapses an agent across roles to the strongest role', () => {
			const claude = { name: 'Claude', email: 'noreply@anthropic.com' };
			const message = 'Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>';
			assert.deepStrictEqual(ids(claude, claude, message), [{ id: 'claudeCode', role: 'author' }]);
			assert.deepStrictEqual(ids(human, claude, message), [{ id: 'claudeCode', role: 'coauthor' }]);
			assert.deepStrictEqual(ids(human, claude, 'Fix'), [{ id: 'claudeCode', role: 'committer' }]);
		});

		test('returns [] for an undefined or empty message', () => {
			assert.deepStrictEqual(getCommitAgents(human, undefined, undefined), []);
			assert.deepStrictEqual(getCommitAgents(human, human, ''), []);
		});
	});

	suite('name', () => {
		test('keeps model detail from the identity', () => {
			const [claude] = getCommitAgents(
				human,
				undefined,
				'x\n\nCo-authored-by: Claude Opus 5.5 <noreply@anthropic.com>',
			);
			assert.deepStrictEqual(claude, {
				id: 'claudeCode',
				label: 'Claude',
				name: 'Claude Opus 5.5',
				role: 'coauthor',
			});
			assert.strictEqual(
				getCommitAgents({ name: 'Kiro (claude-opus-5.5)', email: 'noreply@kiro.dev' }, undefined, undefined)[0]
					.name,
				'Kiro (claude-opus-5.5)',
			);
			assert.strictEqual(
				getCommitAgents(
					{ name: 'Antigravity (Gemini 4 Neon)', email: 'noreply@google.com' },
					undefined,
					undefined,
				)[0].name,
				'Antigravity (Gemini 4 Neon)',
			);
		});

		test('uses the label for bot logins', () => {
			const [devin] = getCommitAgents(
				{
					name: 'devin-ai-integration[bot]',
					email: '158243242+devin-ai-integration[bot]@users.noreply.github.com',
				},
				undefined,
				undefined,
			);
			assert.strictEqual(devin.name, 'Devin');
			assert.strictEqual(
				getCommitAgents({ name: 'cursoragent', email: 'cursoragent@cursor.com' }, undefined, undefined)[0].name,
				'Cursor',
			);
		});

		test('uses the label when the name is empty', () => {
			assert.strictEqual(
				getCommitAgents({ name: '  ', email: 'noreply@anthropic.com' }, undefined, undefined)[0].name,
				'Claude',
			);
			assert.strictEqual(
				getCommitAgents({ name: undefined, email: 'noreply@anthropic.com' }, undefined, undefined)[0].name,
				'Claude',
			);
		});

		test('uses the label for an aider suffixed human name', () => {
			assert.strictEqual(
				getCommitAgents({ name: 'Keith (aider)', email: 'keith@example.com' }, undefined, undefined)[0].name,
				'Aider',
			);
			assert.strictEqual(
				getCommitAgents({ name: 'Keith (aider)', email: 'aider@aider.chat' }, undefined, undefined)[0].name,
				'Aider',
			);
		});
	});
});
