import { Disposable, extensions } from 'vscode';
import { Logger } from '@gitlens/utils/logger.js';
import type { Container } from '../container.js';
import { supportedChatHosts } from '../plus/chat/utils/-webview/chat.utils.js';
import { getHostAppName } from '../system/-webview/vscode.js';
import type { GkAgent } from './agentService.js';
import { isCliAgent } from './agentService.js';
import { claudeExtensionId } from './utils/-webview/claudeExtension.js';

const agentExtensionIds: readonly string[] = [
	claudeExtensionId,
	'GitHub.copilot-chat',
	'openai.chatgpt',
	'saoudrizwan.claude-dev',
	'RooVeterinaryInc.roo-cline',
	'kilocode.Kilo-Code',
	'Google.geminicodeassist',
	'augment.vscode-augment',
	'AmazonWebServices.amazon-q-vscode',
	'Continue.continue',
];

const initialDelayMs = 3000;

function getCliAgentIds(agents: readonly GkAgent[]): string | undefined {
	if (!agents.length) return undefined;

	return agents
		.filter(a => a.detected && (a.type != null ? a.type === 'cli' : isCliAgent(a)))
		.map(a => a.name.toLowerCase())
		.sort()
		.join(',');
}

export function registerAgentTelemetry(container: Container): Disposable {
	let run = 0;

	async function update(): Promise<void> {
		const current = ++run;
		try {
			if (!container.telemetry.enabled) return;

			const host = await getHostAppName();

			const extensionIds: string[] = [];
			const versions: Record<string, string> = {};
			for (const id of agentExtensionIds) {
				const ext = extensions.getExtension(id);
				if (ext == null) continue;

				const key = id.toLowerCase();
				extensionIds.push(key);

				const version = (ext.packageJSON as { version?: unknown }).version;
				if (typeof version === 'string') {
					versions[key] = version;
				}
			}
			extensionIds.sort();

			const attributes: Parameters<typeof container.telemetry.setGlobalAttributes>[0] = {
				'agents.ideChat': host != null && supportedChatHosts.includes(host) ? host : undefined,
				'agents.extensions.ids': extensionIds.join(','),
				'agents.versions': Object.keys(versions).length
					? JSON.stringify(Object.fromEntries(Object.entries(versions).sort(([a], [b]) => (a < b ? -1 : 1))))
					: undefined,
			};

			if (container.agentStatus == null) {
				attributes['agents.cli.ids'] = undefined;
			} else {
				try {
					attributes['agents.cli.ids'] = getCliAgentIds(await container.agents.getAll());
				} catch {
					// KEEP: a failed fetch means unknown, not none; omit the key so the previous value stands
				}
			}

			if (current !== run) return;

			container.telemetry.setGlobalAttributes(attributes);
		} catch (ex) {
			Logger.warn(`Failed to update agent telemetry attributes: ${String(ex)}`);
		}
	}

	let started = false;
	const timer = setTimeout(() => {
		started = true;
		void update();
	}, initialDelayMs);

	const onTrigger = () => {
		if (!started) return;

		void update();
	};

	return Disposable.from(
		{ dispose: () => clearTimeout(timer) },
		extensions.onDidChange(onTrigger),
		container.agents.onDidChangeAgents(onTrigger),
		container.onDidChangeAgentStatus(onTrigger),
	);
}
