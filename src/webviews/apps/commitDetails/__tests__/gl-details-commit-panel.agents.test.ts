import * as assert from 'assert';
import type { TemplateResult } from 'lit';
import type { CommitAgent } from '@gitlens/git/models/commitAgent.js';
import { GlDetailsCommitPanel } from '../components/gl-details-commit-panel.js';

type PanelHarness = {
	autolinksEnabled: boolean;
	commit?: { agents?: CommitAgent[] };
	renderAgentChip(): unknown;
	renderAutoLinksChips(): unknown;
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

function renderStrip(agents: CommitAgent[] | undefined, autolinksEnabled: boolean): string {
	const harness: PanelHarness = {
		autolinksEnabled: autolinksEnabled,
		commit: { agents: agents },
		renderAgentChip: Reflect.get(
			GlDetailsCommitPanel.prototype,
			'renderAgentChip',
		) as PanelHarness['renderAgentChip'],
		renderAutoLinksChips: () => 'AUTOLINK-CHIPS',
	};
	const fn = Reflect.get(GlDetailsCommitPanel.prototype, 'renderEmbeddedAutolinks') as (
		this: PanelHarness,
	) => unknown;
	return flatten(fn.call(harness));
}

const claude: CommitAgent = { id: 'claudeCode', label: 'Claude', name: 'Claude Opus 5.5', role: 'coauthor' };
const codex: CommitAgent = { id: 'codex', label: 'Codex', name: 'Codex', role: 'author' };
const copilot: CommitAgent = { id: 'copilot', label: 'Copilot', name: 'Copilot', role: 'committer' };

suite('GlDetailsCommitPanel agent chip Test Suite', () => {
	test('autolinks off with agents renders the strip with only the agent chip', () => {
		const html = renderStrip([claude], false);

		assert.ok(html.includes('class="autolinks"'));
		assert.ok(html.includes('Claude Opus 5.5'));
		assert.ok(html.includes('icon=claude'));
		assert.ok(!html.includes('AUTOLINK-CHIPS'));
	});

	test('autolinks off without agents renders nothing', () => {
		assert.strictEqual(renderStrip(undefined, false).trim(), '');
		assert.strictEqual(renderStrip([], false).trim(), '');
	});

	test('autolinks on with agents leads with the agent chip', () => {
		const html = renderStrip([claude], true);

		assert.ok(html.includes('class="autolinks"'));
		assert.ok(html.includes('agent-chip'));
		assert.ok(html.indexOf('agent-chip') < html.indexOf('AUTOLINK-CHIPS'));
	});

	test('autolinks on without agents is just the autolink chips', () => {
		const html = renderStrip(undefined, true);

		assert.ok(html.includes('AUTOLINK-CHIPS'));
		assert.ok(!html.includes('agent-chip'));
	});

	test('chip shows the first agent and a +N for the rest', () => {
		const html = renderStrip([claude, codex, copilot], false);

		assert.ok(html.includes('Claude Opus 5.5'));
		assert.ok(html.includes('+2'));
	});

	test('chip has no +N for a single agent', () => {
		assert.ok(!renderStrip([claude], false).includes('+1'));
	});

	test('tooltip lists a role phrase per agent and the accessible name joins them', () => {
		const html = renderStrip([claude, codex, copilot], false);

		assert.ok(html.includes('Co-authored with Claude Opus 5.5\nAuthored by Codex\nCommitted by Copilot'));
		assert.ok(
			html.includes('aria-label=Co-authored with Claude Opus 5.5, Authored by Codex, and Committed by Copilot'),
		);
	});
});

suite('GlDetailsCommitPanel branch indicator Test Suite', () => {
	function renderIndicator(
		reachabilityState: 'idle' | 'loading' | 'loaded' | 'error' | 'unavailable',
		refs: unknown[] | undefined,
	): string {
		const render = Reflect.get(GlDetailsCommitPanel.prototype, 'renderBranchIndicator') as (
			this: Record<string, unknown>,
		) => unknown;
		const harness = {
			reachabilityState: reachabilityState,
			reachability: refs != null ? { partial: true, refs: refs } : undefined,
			primaryReachableRef: undefined,
		};
		return flatten(render.call(harness));
	}

	test('unavailable renders nothing', () => {
		assert.strictEqual(renderIndicator('unavailable', undefined).trim(), '');
	});

	test('loaded with no refs renders Unreachable', () => {
		assert.ok(renderIndicator('loaded', []).includes('Unreachable'));
	});

	test('idle renders the click-to-load button', () => {
		assert.ok(renderIndicator('idle', undefined).includes('metadata-bar__branch-indicator--idle'));
	});
});
