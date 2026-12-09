import * as assert from 'assert';
import type { TemplateResult } from 'lit';
import type { CommitAgent } from '@gitlens/git/models/commitAgent.js';
import { GlCommitAuthor } from '../commit-author.js';

type AuthorHarness = {
	agents?: CommitAgent[];
	renderAgentRoleWithBoldName(agent: CommitAgent): unknown;
};

function flatten(value: unknown): string {
	if (value == null || typeof value === 'boolean') return '';
	if (typeof value === 'string' || typeof value === 'number') return String(value);
	if (Array.isArray(value)) return value.map(flatten).join('');

	const result = value as TemplateResult;
	if (result.strings != null) {
		let text = '';
		for (let i = 0; i < result.strings.length; i++) {
			text += result.strings[i];
			if (i < result.values.length) {
				text += flatten(result.values[i]);
			}
		}
		return text;
	}
	return '';
}

function render(method: 'renderAgentsBlock', agents: CommitAgent[] | undefined): string {
	const fn = Reflect.get(GlCommitAuthor.prototype, method) as (this: AuthorHarness) => unknown;
	const harness: AuthorHarness = {
		agents: agents,
		renderAgentRoleWithBoldName: Reflect.get(
			GlCommitAuthor.prototype,
			'renderAgentRoleWithBoldName',
		) as AuthorHarness['renderAgentRoleWithBoldName'],
	};
	return flatten(fn.call(harness));
}

const claude: CommitAgent = { id: 'claudeCode', label: 'Claude', name: 'Claude Opus 5.5', role: 'coauthor' };
const codex: CommitAgent = { id: 'codex', label: 'Codex', name: 'Codex', role: 'author' };
const copilot: CommitAgent = { id: 'copilot', label: 'Copilot', name: 'Copilot', role: 'committer' };

suite('GlCommitAuthor agents Test Suite', () => {
	test('popover block lists a role phrase per agent and the matching sources', () => {
		const html = render('renderAgentsBlock', [claude, codex, copilot]);

		assert.ok(html.includes('AI assistance'));
		assert.ok(html.includes('Co-authored with'));
		assert.ok(html.includes('Authored by'));
		assert.ok(html.includes('Committed by'));
		assert.ok(html.includes('Co-authored-by trailers'));
		assert.ok(html.includes('author and committer'));
	});

	test('popover block shows only the trailer source for co-authors', () => {
		const html = render('renderAgentsBlock', [claude]);

		assert.ok(html.includes('Co-authored-by trailers'));
		assert.ok(!html.includes('author and committer'));
	});

	test('popover block renders nothing without agents', () => {
		assert.strictEqual(render('renderAgentsBlock', undefined).trim(), '');
		assert.strictEqual(render('renderAgentsBlock', []).trim(), '');
	});
});
