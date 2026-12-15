export function classifyClaudeSessionHost(
	_pid: number,
	_sessionsDir?: string,
): Promise<'extension' | 'cli' | undefined> {
	return Promise.resolve(undefined);
}

export interface LiveClaudeSession {
	sessionId: string;
	pid?: number;
	cwd?: string;
	kind?: string;
	waitingFor?: string;
	status?: string;
	state?: string;
}

export interface LiveClaudeSessionsResult {
	sessions: ReadonlyMap<string, LiveClaudeSession>;
	unanswered: boolean;
	path: string | undefined;
}

export function getLiveClaudeSessions(_command?: string, _timeoutMs?: number): Promise<LiveClaudeSessionsResult> {
	return Promise.resolve({ sessions: new Map(), unanswered: false, path: undefined });
}
