import type { RowAdornment, RowAdornmentProvider } from '@gitkraken/commit-graph/engine/adornments.js';
import { RowAdornmentInvalidateEvent } from '@gitkraken/commit-graph/engine/adornments.js';
import type { ProcessedGraphRow, Sha } from '@gitkraken/commit-graph/engine/types.js';
import type { TemplateResult } from 'lit';
import { html } from 'lit';
import type { CommitAgent } from '@gitlens/git/models/commitAgent.js';
import type { GitGraphRow } from '@gitlens/git/models/graph.js';
import { agentProviderIcon, getCommitAgentRoleText } from '../../../shared/agentUtils.js';

export interface AgentAdornmentProvider extends RowAdornmentProvider<TemplateResult, readonly CommitAgent[]> {
	setRows(rows: readonly GitGraphRow[] | undefined): void;
	reset(staleRows?: readonly GitGraphRow[]): void;
}

export function createAgentAdornmentProvider(): AgentAdornmentProvider {
	let agentsBySha = new Map<Sha, readonly CommitAgent[]>();
	let lastRows: readonly GitGraphRow[] | undefined;
	// KEEP: sticky until reset() so a filter that hides every agent row doesn't collapse the column
	let seen = false;
	const invalidate = new EventTarget();

	return {
		zone: 'author',
		placement: 'before',
		invalidate: invalidate,

		reserveSlot: function (): boolean {
			return seen;
		},

		setRows: function (rows: readonly GitGraphRow[] | undefined): void {
			if (rows === lastRows) return;

			lastRows = rows;

			const previousSize = agentsBySha.size;
			const next = new Map<Sha, readonly CommitAgent[]>();
			let added: Sha[] | undefined;
			if (rows != null) {
				for (const row of rows) {
					if (row.agents == null) continue;

					next.set(row.sha, row.agents);
					if (!agentsBySha.has(row.sha)) {
						(added ??= []).push(row.sha);
					}
				}
			}
			agentsBySha = next;
			if (next.size) {
				seen = true;
			}

			if (next.size - (added?.length ?? 0) < previousSize) {
				invalidate.dispatchEvent(new RowAdornmentInvalidateEvent('all'));
			} else if (added != null) {
				invalidate.dispatchEvent(new RowAdornmentInvalidateEvent('all', added));
			}
		},

		reset: function (staleRows?: readonly GitGraphRow[]): void {
			lastRows = staleRows;
			seen = false;
			if (agentsBySha.size) {
				agentsBySha = new Map<Sha, readonly CommitAgent[]>();
				invalidate.dispatchEvent(new RowAdornmentInvalidateEvent('all'));
			}
		},

		provideRowAdornment: function (row: ProcessedGraphRow): RowAdornment<readonly CommitAgent[]> | undefined {
			const agents = agentsBySha.get(row.sha);
			return agents != null ? { context: agents } : undefined;
		},

		resolveAdornment: function (_row: ProcessedGraphRow, agents?: readonly CommitAgent[]): TemplateResult | null {
			if (!agents?.length) return null;

			return html`<code-icon
				class="agent-attribution"
				icon=${agentProviderIcon(agents[0].id)}
				aria-hidden="true"
				data-tooltip=${agents.map(a => getCommitAgentRoleText(a)).join('\n')}
			></code-icon>`;
		},

		describeForA11y: function (_row: ProcessedGraphRow, agents?: readonly CommitAgent[]): string | null {
			if (!agents?.length) return null;

			return agents.map(a => getCommitAgentRoleText(a)).join(', ');
		},
	};
}
