import { ThemeIcon } from 'vscode';
import { getAgentIcon } from '@gitlens/agents/agentCapabilities.js';
import { getHookClientId } from '../agentHooks.js';

export function getAgentTerminalIcon(agentName: string): ThemeIcon {
	return new ThemeIcon(getAgentIcon(getHookClientId(agentName)));
}
