import type { CommitAgent, CommitAgentRole } from '../models/commitAgent.js';

export interface CommitAgentIdentity {
	readonly name: string | undefined;
	readonly email: string | undefined;
}

interface AgentRule {
	readonly id: string;
	readonly label: string;
}

function rule(id: string, label: string, emails: string[], map: Map<string, AgentRule>): AgentRule {
	const r: AgentRule = { id: id, label: label };
	for (const email of emails) {
		map.set(email, r);
	}
	return r;
}

const exactEmails = new Map<string, AgentRule>();

rule('claudeCode', 'Claude', ['noreply@anthropic.com'], exactEmails);
rule(
	'codex',
	'Codex',
	[
		'noreply@openai.com',
		'codex@openai.com',
		'267193182+codex@users.noreply.github.com',
		'199175422+chatgpt-codex-connector[bot]@users.noreply.github.com',
		'chatgpt-codex-connector[bot]@users.noreply.github.com',
	],
	exactEmails,
);
const copilot = rule(
	'copilot',
	'Copilot',
	['copilot@github.com', 'copilot-swe-agent[bot]@users.noreply.github.com'],
	exactEmails,
);
rule('cursor', 'Cursor', ['cursoragent@cursor.com', '199161495+cursoragent@users.noreply.github.com'], exactEmails);
rule('augment', 'Augment', ['code@augmentcode.com', 'noreply@augmentcode.com'], exactEmails);
rule('amp', 'Amp', ['amp@ampcode.com'], exactEmails);
const antigravity = rule(
	'antigravity',
	'Antigravity',
	['antigravity@google.com', 'noreply@antigravity.dev', '358880572+antigravity-google-bot@users.noreply.github.com'],
	exactEmails,
);
const aider = rule('aider', 'Aider', ['aider@aider.chat'], exactEmails);
rule('ona', 'Ona', ['no-reply@ona.com'], exactEmails);
rule('kiro', 'Kiro', ['noreply@kiro.dev', '244629292+kiro-agent@users.noreply.github.com'], exactEmails);
rule('trae', 'Trae', ['traecli@bytedance.com', 'solo-agent@trae.ai'], exactEmails);
rule('windsurf', 'Windsurf', ['cascade@windsurf.com', 'noreply@windsurf.com'], exactEmails);
rule(
	'jules',
	'Jules',
	['161369871+google-labs-jules[bot]@users.noreply.github.com', 'google-labs-jules[bot]@users.noreply.github.com'],
	exactEmails,
);
rule(
	'devin',
	'Devin',
	[
		'158243242+devin-ai-integration[bot]@users.noreply.github.com',
		'devin-ai-integration[bot]@users.noreply.github.com',
	],
	exactEmails,
);
rule(
	'opencode',
	'OpenCode',
	[
		'noreply@opencode.ai',
		'opencode@opencode.ai',
		'219766164+opencode-agent[bot]@users.noreply.github.com',
		'opencode-agent[bot]@users.noreply.github.com',
	],
	exactEmails,
);

const copilotIdRegex = /^\d+\+copilot@users\.noreply\.github\.com$/;
const aiderNameSuffixRegex = /\s\(aider\)$/i;
const coauthorTrailerRegex = /^\s*co-authored-by\s*:\s*(.+)$/i;
const coauthorTestRegex = /co-authored-by/i;
const paragraphBreakRegex = /\r?\n[ \t]*\r?\n/;
const botSuffixRegex = /\[bot\]$/i;

function findRule(email: string | undefined, name: string | undefined, allowNameRules: boolean): AgentRule | undefined {
	if (email != null) {
		const normalized = email.trim().toLowerCase();
		const match = exactEmails.get(normalized);
		if (match != null) return match;

		if (copilotIdRegex.test(normalized)) return copilot;

		if (normalized === 'noreply@google.com' && name?.trim().toLowerCase().startsWith('antigravity')) {
			return antigravity;
		}
	}

	if (allowNameRules && name != null && aiderNameSuffixRegex.test(name.trim())) return aider;

	return undefined;
}

function getAgentName(matched: AgentRule, identity: CommitAgentIdentity): string {
	const name = identity.name?.trim();
	if (!name) return matched.label;
	if (botSuffixRegex.test(name)) return matched.label;
	if (matched === aider && aiderNameSuffixRegex.test(name)) return matched.label;

	const email = identity.email?.trim().toLowerCase();
	if (email != null) {
		const at = email.indexOf('@');
		if (at > 0) {
			const plus = email.indexOf('+');
			const login = email.slice(plus > -1 && plus < at ? plus + 1 : 0, at);
			if (login === name.toLowerCase()) return matched.label;
		}
	}

	return name;
}

function parseCoauthors(message: string): CommitAgentIdentity[] {
	const decoded = message.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
	const paragraphs = decoded.trimEnd().split(paragraphBreakRegex);
	const last = paragraphs.at(-1) ?? '';

	const identities: CommitAgentIdentity[] = [];
	for (const line of last.split(/\r?\n/)) {
		const match = coauthorTrailerRegex.exec(line);
		if (match == null) continue;

		const value = match[1];
		const lt = value.indexOf('<');
		if (lt === -1) continue;

		const gt = value.indexOf('>', lt);
		const email = value.slice(lt + 1, gt === -1 ? undefined : gt).trim();
		if (!email) continue;

		identities.push({ name: value.slice(0, lt).trim(), email: email });
	}
	return identities;
}

export function getCommitAgents(
	author: CommitAgentIdentity,
	committer: CommitAgentIdentity | undefined,
	message: string | undefined,
): CommitAgent[] {
	let agents: CommitAgent[] | undefined;

	function add(identity: CommitAgentIdentity, role: CommitAgentRole, allowNameRules: boolean): void {
		const matched = findRule(identity.email, identity.name, allowNameRules);
		if (matched == null) return;

		agents ??= [];
		for (const a of agents) {
			if (a.id === matched.id) return;
		}
		agents.push({ id: matched.id, label: matched.label, name: getAgentName(matched, identity), role: role });
	}

	add(author, 'author', true);

	if (message != null && coauthorTestRegex.test(message)) {
		for (const identity of parseCoauthors(message)) {
			add(identity, 'coauthor', false);
		}
	}

	if (committer != null) {
		add(committer, 'committer', true);
	}

	return agents ?? [];
}
