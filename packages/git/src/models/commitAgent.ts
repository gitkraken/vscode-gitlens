export type CommitAgentRole = 'author' | 'committer' | 'coauthor';

export interface CommitAgent {
	/** Stable agent id, e.g. `'claudeCode'`, `'codex'`, `'cursor'`. */
	readonly id: string;
	/** Brand name, e.g. 'Claude'. */
	readonly label: string;
	/** Name from the commit identity when it adds detail (e.g. 'Claude Opus 5.5'), else `label`. */
	readonly name: string;
	readonly role: CommitAgentRole;
}
