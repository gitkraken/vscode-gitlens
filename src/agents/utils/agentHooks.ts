import { getAgentCapabilities } from '@gitlens/agents/agentCapabilities.js';

/** `gk agents list` reports the Claude Code CLI agent as `claude-cli`; `gk ai hook install` expects
 *  `claude-code` for that same agent. Every other agent's id passes through unchanged. */
export function getHookClientId(agentName: string): string {
	return agentName === 'claude-cli' ? 'claude-code' : agentName;
}

/** KEEP: gate on a capability descriptor, not on `gk` reporting hooks; without one GitLens can't read the client's events. */
export function areHooksOfferedForAgent(agentName: string): boolean {
	return getAgentCapabilities(getHookClientId(agentName)) != null;
}

/**
 * The activation hint a `gk agents list` agent's capability descriptor carries, if any — see
 * `AgentCapabilities.manualActivation`. `undefined` when the agent has no descriptor (see
 * {@link areHooksOfferedForAgent}) or its descriptor requires no extra step beyond installing.
 *
 * Shared by every surface that reports hooks install state (the install-completion toast, the
 * Agents settings table, and the webview RPC boundary), so the {@link getHookClientId} translation
 * and the descriptor lookup happen in exactly one place.
 */
export function getManualActivationHint(agentName: string): string | undefined {
	return getAgentCapabilities(getHookClientId(agentName))?.manualActivation;
}

/**
 * Strips the markdown-style backticks an activation hint is authored with, for surfaces that render
 * plain text and would otherwise show them literally — a VS Code notification is not markdown.
 *
 * The backticks stay in the authored string rather than being dropped at the source because a
 * surface that CAN style the command (the Agents settings popover) needs to know which span it is.
 */
export function stripHintCodeMarkers(hint: string): string {
	return hint.replace(/`([^`]+)`/g, '$1');
}
