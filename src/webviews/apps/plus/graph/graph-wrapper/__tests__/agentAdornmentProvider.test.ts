import * as assert from 'assert';
import { RowAdornmentInvalidateEvent } from '@gitkraken/commit-graph/engine/adornments.js';
import type { ProcessedGraphRow } from '@gitkraken/commit-graph/engine/types.js';
import type { CommitAgent } from '@gitlens/git/models/commitAgent.js';
import type { GitGraphRow } from '@gitlens/git/models/graph.js';
import { agentProviderIcon } from '../../../../shared/agentUtils.js';
import type { AgentAdornmentProvider } from '../agentAdornmentProvider.js';
import { createAgentAdornmentProvider } from '../agentAdornmentProvider.js';

const claude: CommitAgent = { id: 'claudeCode', label: 'Claude', name: 'Claude Opus 5.5', role: 'coauthor' };
const copilot: CommitAgent = { id: 'copilot', label: 'Copilot', name: 'Copilot', role: 'author' };
const codex: CommitAgent = { id: 'codex', label: 'Codex', name: 'Codex', role: 'committer' };

function row(sha: string, agents?: CommitAgent[]): GitGraphRow {
	const r: GitGraphRow = {
		sha: sha,
		parents: [],
		author: 'Eric',
		email: 'eric@example.com',
		date: 0,
		message: sha,
		kind: 'commit',
	};
	if (agents != null) {
		r.agents = agents;
	}
	return r;
}

function processed(sha: string): ProcessedGraphRow {
	return { sha: sha } as unknown as ProcessedGraphRow;
}

function recordInvalidations(provider: AgentAdornmentProvider): { shas: string[] | undefined; type: string }[] {
	const events: { shas: string[] | undefined; type: string }[] = [];
	provider.invalidate!.addEventListener(RowAdornmentInvalidateEvent.type, e => {
		const detail = (e as RowAdornmentInvalidateEvent).detail;
		events.push({ shas: detail.shas != null ? [...detail.shas].sort() : undefined, type: detail.type });
	});
	return events;
}

suite('agentAdornmentProvider', () => {
	test('renders in the author zone ahead of the author', () => {
		const provider = createAgentAdornmentProvider();
		assert.strictEqual(provider.zone, 'author');
		assert.strictEqual(provider.placement, 'before');
	});

	test('looks rows up by sha and returns nothing for rows without agents', () => {
		const provider = createAgentAdornmentProvider();
		provider.setRows([row('a', [claude]), row('b'), row('c', [copilot, codex])]);

		assert.deepStrictEqual(provider.provideRowAdornment(processed('a')), { context: [claude] });
		assert.deepStrictEqual(provider.provideRowAdornment(processed('c')), { context: [copilot, codex] });
		assert.strictEqual(provider.provideRowAdornment(processed('b')), undefined);
		assert.strictEqual(provider.provideRowAdornment(processed('missing')), undefined);

		assert.strictEqual(provider.resolveAdornment(processed('b'), undefined), null);
		assert.strictEqual(provider.resolveAdornment(processed('b'), []), null);
		assert.strictEqual(provider.describeForA11y!(processed('b'), undefined), null);
	});

	test('reserveSlot turns on with the first agent row and stays on until reset', () => {
		const provider = createAgentAdornmentProvider();
		assert.strictEqual(provider.reserveSlot!(), false);

		provider.setRows([row('a')]);
		assert.strictEqual(provider.reserveSlot!(), false);

		provider.setRows([row('a'), row('b', [claude])]);
		assert.strictEqual(provider.reserveSlot!(), true);

		provider.setRows([row('x')]);
		assert.strictEqual(provider.reserveSlot!(), true);

		provider.setRows(undefined);
		assert.strictEqual(provider.reserveSlot!(), true);

		provider.reset();
		assert.strictEqual(provider.reserveSlot!(), false);
	});

	test('reset clears agent rows and invalidates them', () => {
		const provider = createAgentAdornmentProvider();
		const rows = [row('b', [claude])];
		provider.setRows(rows);
		const events = recordInvalidations(provider);

		provider.reset();
		assert.deepStrictEqual(events, [{ shas: undefined, type: 'all' }]);
		assert.strictEqual(provider.provideRowAdornment(processed('b')), undefined);

		provider.setRows(rows);
		assert.deepStrictEqual(provider.provideRowAdornment(processed('b')), { context: [claude] });
		assert.strictEqual(provider.reserveSlot!(), true);
	});

	test("reset ignores the previous repository's rows until new rows arrive", () => {
		const provider = createAgentAdornmentProvider();
		const previous = [row('b', [claude])];
		provider.setRows(previous);

		provider.reset(previous);
		provider.setRows(previous);
		assert.strictEqual(provider.reserveSlot!(), false);
		assert.strictEqual(provider.provideRowAdornment(processed('b')), undefined);

		provider.setRows([row('p')]);
		assert.strictEqual(provider.reserveSlot!(), false);

		provider.setRows([row('p'), row('q', [codex])]);
		assert.strictEqual(provider.reserveSlot!(), true);
	});

	test('invalidates only the newly arrived agent rows when rows grow', () => {
		const provider = createAgentAdornmentProvider();
		const events = recordInvalidations(provider);

		const first = [row('a', [claude]), row('b')];
		provider.setRows(first);
		assert.deepStrictEqual(events, [{ shas: ['a'], type: 'all' }]);

		provider.setRows([...first, row('c', [copilot]), row('d'), row('e', [codex])]);
		assert.deepStrictEqual(events[1], { shas: ['c', 'e'], type: 'all' });
		assert.strictEqual(events.length, 2);
	});

	test('does not invalidate when the rows are unchanged or carry no new agent rows', () => {
		const provider = createAgentAdornmentProvider();
		const rows = [row('a', [claude])];
		provider.setRows(rows);

		const events = recordInvalidations(provider);
		provider.setRows(rows);
		provider.setRows([...rows, row('b')]);
		assert.deepStrictEqual(events, []);

		const empty = createAgentAdornmentProvider();
		const emptyEvents = recordInvalidations(empty);
		empty.setRows([row('a'), row('b')]);
		assert.deepStrictEqual(emptyEvents, []);
	});

	test('a wholesale replace drops the old rows and invalidates every row', () => {
		const provider = createAgentAdornmentProvider();
		provider.setRows([row('a', [claude]), row('b', [copilot])]);

		const events = recordInvalidations(provider);
		provider.setRows([row('z', [codex])]);

		assert.deepStrictEqual(events, [{ shas: undefined, type: 'all' }]);
		assert.strictEqual(provider.provideRowAdornment(processed('a')), undefined);
		assert.deepStrictEqual(provider.provideRowAdornment(processed('z')), { context: [codex] });

		provider.setRows([row('q')]);
		assert.deepStrictEqual(events[1], { shas: undefined, type: 'all' });
		assert.strictEqual(provider.reserveSlot!(), true);
	});

	test('tooltip and accessible text name every agent by role', () => {
		const provider = createAgentAdornmentProvider();
		const result = provider.resolveAdornment(processed('a'), [copilot, claude, codex]);
		assert.ok(result != null && !(result instanceof Promise));
		assert.strictEqual(
			result.values[1],
			'Authored by Copilot\nCo-authored with Claude Opus 5.5\nCommitted by Codex',
		);

		assert.strictEqual(
			provider.describeForA11y!(processed('a'), [claude, codex]),
			'Co-authored with Claude Opus 5.5, Committed by Codex',
		);
	});

	test('renders only the first agent icon, with every agent in its tooltip and no row control', () => {
		const provider = createAgentAdornmentProvider();
		const result = provider.resolveAdornment(processed('a'), [claude, codex]);
		assert.ok(result != null && !(result instanceof Promise));

		const markup = result.strings.join('');
		assert.ok(markup.includes('<code-icon'));
		assert.ok(markup.includes('class="agent-attribution"'));
		assert.ok(!markup.includes('data-row-control'));
		assert.strictEqual(result.values.length, 2);
		assert.strictEqual(result.values[0], agentProviderIcon('claudeCode'));
		assert.strictEqual(result.values[1], 'Co-authored with Claude Opus 5.5\nCommitted by Codex');
	});
});
