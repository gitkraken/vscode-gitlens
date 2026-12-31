import type { Terminal, TerminalShellExecution, TerminalShellIntegration } from 'vscode';
import { commands, Disposable, env, l10n, window, workspace } from 'vscode';
import { writeAgentPromptFile } from '@env/agents/agentPromptFile.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getAgentTerminalIcon } from '../../agents/utils/-webview/agentIcon.js';
import { openTerminal } from '../../system/-webview/terminal.js';
import type { ChatMode } from '../chat/utils/-webview/chat.utils.js';
import { openChat } from '../chat/utils/-webview/chat.utils.js';
import type { AgentDescriptor } from './agentDescriptor.js';
import { claudeExtensionOpenCommand, isAgentAvailable } from './agentRegistry.js';

const defaultBootDelayMs = 1500;
/** A running TUI takes a paste at once; a short pause lets the terminal come to the front first */
const defaultReuseDelayMs = 300;
/** How long to wait for a new terminal's shell integration before launching the CLI without it */
const shellIntegrationWaitMs = 3000;
const exitAfterPasteWaitMs = 3000;

// VT bracketed-paste markers (xterm convention). Wrapping a payload between these tells the TUI
// "this is one paste block" so embedded CRs are content (soft newlines), not submissions.
const bpmStart = '\u001b[200~';
const bpmEnd = '\u001b[201~';

class CliAgentExitedError extends Error {}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export interface RunAgentOptions {
	/** Working directory for the CLI dispatch path. Required for CLI; ignored by IDE chat / extension. */
	readonly cwd?: string;
	/** When true, request the host to auto-submit the prompt. Honored by Copilot Chat via
	 *  `isPartialQuery: false`; other hosts already paste-without-Enter (no-op). CLI always
	 *  auto-submits via paste+Enter and ignores this flag. */
	readonly autoExecute?: boolean;
	/** Chat mode hint for the IDE chat path. Honored by Copilot Chat; ignored by other hosts and
	 *  by CLI/extension dispatches. */
	readonly mode?: ChatMode;
	/** CLI only: a key under which the CLI session is kept. A later dispatch with the same key goes into
	 *  the same terminal, as the next turn of the same conversation, as long as the CLI is still running
	 *  there — so a review that follows another carries what the agent already learned. Reuse needs the
	 *  terminal's shell integration, which tells when the CLI exits; without it every dispatch opens a
	 *  terminal of its own. */
	readonly session?: string;
}

export interface RunAgentResult {
	readonly success: boolean;
	/** Set when `success === false` and the prompt has been copied to the clipboard as a fallback. */
	readonly clipboardCopiedAsFallback?: boolean;
	/** Set when `success === false` because the CLI agent exited before it took the prompt. */
	readonly agentExited?: boolean;
	readonly error?: Error;
}

/**
 * Dispatches a rendered prompt to the chosen agent. Re-validates the descriptor at dispatch time —
 * picker-time validation does not guarantee dispatch-time validity (different window / profile / env).
 *
 * On failure, copies the prompt to the system clipboard so the work isn't lost (unless `prompt` is
 * empty — nothing to preserve), and returns `success: false` so the caller can surface a toast with
 * retry / pick-another affordances.
 */
export async function runAgent(
	descriptor: AgentDescriptor,
	prompt: string,
	options?: RunAgentOptions,
): Promise<RunAgentResult> {
	// Re-validate before dispatch.
	if (!(await isAgentAvailable(descriptor))) {
		if (!prompt) {
			return {
				success: false,
				error: new Error(l10n.t("Agent '{0}' is no longer available", descriptor.label)),
			};
		}

		await copyPromptAsFallback(prompt);
		return {
			success: false,
			clipboardCopiedAsFallback: true,
			error: new Error(l10n.t("Agent '{0}' is no longer available", descriptor.label)),
		};
	}

	try {
		switch (descriptor.kind) {
			case 'ide-chat':
				await openChat(prompt, { execute: options?.autoExecute, mode: options?.mode });
				return { success: true };
			case 'claude-extension':
				await commands.executeCommand(claudeExtensionOpenCommand, undefined, prompt);
				return { success: true };
			case 'cli':
				await dispatchCli(descriptor, prompt, options);
				return { success: true };
		}
	} catch (ex) {
		Logger.error(ex, 'agentDispatch', 'runAgent');
		if (!prompt) {
			return { success: false, error: ex instanceof Error ? ex : new Error(String(ex)) };
		}

		await copyPromptAsFallback(prompt);
		return {
			success: false,
			clipboardCopiedAsFallback: true,
			agentExited: ex instanceof CliAgentExitedError,
			error: ex instanceof Error ? ex : new Error(String(ex)),
		};
	}
}

/** The CLI sessions kept for reuse, by the caller's key, with the agent running in each. An entry lives
 *  while its terminal is open and the CLI command the shell integration started in it has not ended. */
const cliSessions = new Map<
	string,
	{ terminal: Terminal; execution: TerminalShellExecution; agent: AgentDescriptor & { kind: 'cli' } }
>();
let cliSessionWatcher: Disposable | undefined;

function watchCliSessions(): void {
	cliSessionWatcher ??= Disposable.from(
		window.onDidCloseTerminal(terminal => {
			for (const [key, session] of cliSessions) {
				if (session.terminal === terminal) {
					cliSessions.delete(key);
				}
			}
		}),
		// The CLI exited (the user left it, it crashed): the terminal is a plain shell now, and a prompt
		// pasted into it would run as commands — forget the session
		window.onDidEndTerminalShellExecution(e => {
			for (const [key, session] of cliSessions) {
				if (session.execution === e.execution) {
					cliSessions.delete(key);
				}
			}
		}),
	);
}

function getLiveCliSession(key: string): Terminal | undefined {
	const session = cliSessions.get(key);
	if (session == null) return undefined;

	if (session.terminal.exitStatus != null || !window.terminals.includes(session.terminal)) {
		cliSessions.delete(key);
		return undefined;
	}
	return session.terminal;
}

/** The agent running in the CLI session kept under `key`, while it still runs — a prompt for that session
 *  can go straight to it, with no agent to choose. */
export function getLiveCliSessionAgent(key: string): AgentDescriptor | undefined {
	return getLiveCliSession(key) != null ? cliSessions.get(key)?.agent : undefined;
}

/** Shell integration arrives a moment after the terminal does; wait for it, but not forever. */
function waitForShellIntegration(terminal: Terminal, timeoutMs: number): Promise<TerminalShellIntegration | undefined> {
	if (terminal.shellIntegration != null) return Promise.resolve(terminal.shellIntegration);

	return new Promise(resolve => {
		let listener: Disposable | undefined;
		const timer = setTimeout(() => {
			listener?.dispose();
			resolve(undefined);
		}, timeoutMs);
		listener = window.onDidChangeTerminalShellIntegration(e => {
			if (e.terminal !== terminal) return;

			clearTimeout(timer);
			listener?.dispose();
			resolve(e.shellIntegration);
		});
	});
}

export function pastePrompt(terminal: Terminal, prompt: string): void {
	// KEEP: not `sendSequence`, which resolves VS Code variables such as `${file}` in the prompt,
	// and not `paste`, which warns and overwrites the clipboard
	terminal.sendText(`${bpmStart}${prompt.replace(/\r?\n/g, '\r')}${bpmEnd}\r`, false);
}

async function dispatchCli(
	descriptor: AgentDescriptor & { kind: 'cli' },
	prompt: string,
	options?: RunAgentOptions,
): Promise<void> {
	const cwd = options?.cwd ?? workspace.workspaceFolders?.[0]?.uri.fsPath;
	const executable = descriptor.agent.executable;
	if (executable == null) {
		throw new Error(l10n.t("CLI agent '{0}' has no executable path", descriptor.label));
	}

	// The session's terminal, when the caller keeps one and this agent's CLI is still running in it: the prompt
	// goes in as the next turn of that conversation. Another agent asked for (picked after a failure, or named)
	// starts a session of its own, which takes the key over
	const sessionKey = options?.session;
	const existing =
		sessionKey != null && cliSessions.get(sessionKey)?.agent.id === descriptor.id
			? getLiveCliSession(sessionKey)
			: undefined;
	if (existing != null) {
		existing.show();
		if (!prompt) return;

		await wait(defaultReuseDelayMs);
		pastePrompt(existing, prompt);
		return;
	}

	const terminal = openTerminal({
		name: descriptor.label,
		cwd: cwd,
		iconPath: getAgentTerminalIcon(descriptor.agent.name),
	});
	terminal.show();

	// Without shell integration there is no telling a live CLI from the shell it leaves behind,
	// so the terminal is not kept and a paste goes in unchecked
	const integration =
		prompt || sessionKey != null ? await waitForShellIntegration(terminal, shellIntegrationWaitMs) : undefined;
	const launch =
		prompt && descriptor.agent.name === 'claude-cli'
			? await getLaunchWithPrompt(executable, terminal.state.shell ?? getShellType(env.shell), prompt)
			: undefined;
	if (integration == null) {
		if (launch != null) {
			const closed = window.onDidCloseTerminal(t => {
				if (t !== terminal) return;

				closed.dispose();
				launch.dispose();
			});
			terminal.sendText(launch.commandLine, true);
			return;
		}

		terminal.sendText(executable, true);
		if (!prompt) return;

		await wait(defaultBootDelayMs);
		terminal.show();
		pastePrompt(terminal, prompt);
		return;
	}

	const execution = integration.executeCommand(launch?.commandLine ?? executable);
	if (sessionKey != null) {
		watchCliSessions();
		cliSessions.set(sessionKey, { terminal: terminal, execution: execution, agent: descriptor });
	}
	if (!prompt) {
		launch?.dispose();
		return;
	}

	let stopWatching: Disposable | undefined;
	const exited = new Promise<true>(resolve => {
		stopWatching = Disposable.from(
			window.onDidEndTerminalShellExecution(e => {
				if (e.execution === execution) {
					resolve(true);
				}
			}),
			window.onDidCloseTerminal(t => {
				if (t === terminal) {
					resolve(true);
				}
			}),
		);
	});
	const exitedWithin = (ms: number) => Promise.race([exited, wait(ms).then(() => false as const)]);

	try {
		// KEEP: a prompt pasted after the CLI exits lands in the shell, which runs it as commands
		if (await exitedWithin(defaultBootDelayMs)) {
			throw new CliAgentExitedError(`CLI agent '${descriptor.label}' exited before it took the prompt`);
		}

		if (launch == null) {
			terminal.show();
			pastePrompt(terminal, prompt);
		}

		if (await exitedWithin(exitAfterPasteWaitMs)) {
			throw new CliAgentExitedError(`CLI agent '${descriptor.label}' exited before it took the prompt`);
		}
	} finally {
		stopWatching?.dispose();
		launch?.dispose();
	}
}

// KEEP: pasted, the prompt's Enter answers the CLI's trust question; as a literal argument it needs per-shell escaping
async function getLaunchWithPrompt(
	executable: string,
	shell: string | undefined,
	prompt: string,
): Promise<(Disposable & { commandLine: string }) | undefined> {
	const file = await writeAgentPromptFile(prompt);
	if (file == null) return undefined;

	const commandLine = getPromptFileCommandLine(executable, shell, file.path);
	if (commandLine == null) {
		file.dispose();
		return undefined;
	}
	return { commandLine: commandLine, dispose: () => void file.dispose() };
}

function getShellType(shellPath: string): string | undefined {
	const name = shellPath
		.split(/[\\/]/)
		.pop()
		?.replace(/\.exe$/i, '')
		.toLowerCase();
	return name === 'powershell' ? 'pwsh' : name || undefined;
}

export function getPromptFileCommandLine(
	executable: string,
	shell: string | undefined,
	path: string,
): string | undefined {
	switch (shell) {
		case 'bash':
		case 'zsh':
		case 'sh':
		case 'ksh': {
			const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
			return `${quote(executable)} "$(cat ${quote(path)})"`;
		}
		case 'fish': {
			const quote = (value: string) => `'${value.replace(/[\\']/g, '\\$&')}'`;
			return `${quote(executable)} (cat ${quote(path)} | string collect)`;
		}
		default:
			return undefined;
	}
}

async function copyPromptAsFallback(prompt: string): Promise<void> {
	try {
		await env.clipboard.writeText(prompt);
	} catch (ex) {
		Logger.error(ex, 'agentDispatch', 'copyPromptAsFallback');
	}
}
