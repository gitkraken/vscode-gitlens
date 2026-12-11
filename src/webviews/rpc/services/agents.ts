import { Disposable, env, window } from 'vscode';
import { isMac } from '@env/platform.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { GkAgent } from '../../../agents/agentService.js';
import { isCliAgent } from '../../../agents/agentService.js';
import type {
	AgentSessionState,
	PastAgentSessionDetail,
	PastAgentSessionsResult,
} from '../../../agents/models/agentSessionState.js';
import { areHooksOfferedForAgent, getManualActivationHint } from '../../../agents/utils/agentHooks.js';
import type { Container } from '../../../container.js';
import { openMacPrivacySecuritySettings } from '../../../messages.js';
import type { AgentDescriptor } from '../../../plus/agents/agentDescriptor.js';
import { getNonCliAgents } from '../../../plus/agents/agentRegistry.js';
import { configuration } from '../../../system/-webview/configuration.js';
import { getContext, onDidChangeContext } from '../../../system/-webview/context.js';
import { getHostAppName, toMcpInstallProvider } from '../../../system/-webview/vscode.js';
import type { EventVisibilityBuffer, SubscriptionTracker } from '../eventVisibilityBuffer.js';
import { createRpcEventSubscription } from '../eventVisibilityBuffer.js';
import type { AgentInfo, ClaudeLiveListingState, RpcEventSubscription } from './types.js';

export function toAgentInfo(d: AgentDescriptor): AgentInfo {
	return {
		id: d.id,
		label: d.label,
		kind: d.kind,
		mcp: d.kind === 'cli' ? { supported: d.agent.mcpSupported, installed: d.agent.mcpInstalled } : undefined,
		hooks: d.kind === 'cli' ? { supported: d.agent.hooksSupported, installed: d.agent.hooksInstalled } : undefined,
	};
}

/** Maps a hook-capable IDE agent (cursor, antigravity, ...) that isn't a detected CLI into its
 *  "Editors" section row — hooks control only, no Default/MCP actions. */
export function toHookOnlyAgentInfo(agent: GkAgent): AgentInfo {
	return {
		id: agent.name,
		label: agent.displayName || agent.name,
		kind: 'editor',
		detected: agent.detected,
		mcp: { supported: agent.mcpSupported, installed: agent.mcpInstalled },
		hooks: { supported: agent.hooksSupported, installed: agent.hooksInstalled },
	};
}

/** Maps a known CLI agent (detected or not) into its CLI-section row. Keeps the `cli:` id prefix the
 *  settings-table dispatch expects. Undetected agents carry `detected: false` for the dimmed treatment. */
function toCliAgentInfo(agent: GkAgent): AgentInfo {
	return {
		id: `cli:${agent.name}`,
		label: agent.displayName || agent.name,
		kind: 'cli',
		detected: agent.detected,
		mcp: { supported: agent.mcpSupported, installed: agent.mcpInstalled },
		hooks: areHooksOfferedForAgent(agent.name)
			? {
					supported: agent.hooksSupported,
					installed: agent.hooksInstalled,
					manualActivation: getManualActivationHint(agent.name),
				}
			: undefined,
	};
}

export class AgentsService {
	/** Fired when the detected-agent list or the default agent changes. */
	readonly onAgentsChanged: RpcEventSubscription<AgentInfo[]>;

	/** Fired when live agent sessions change, including a full resync when `agentStatus` itself swaps. */
	readonly onSessionsChanged: RpcEventSubscription<AgentSessionState[]>;

	readonly onClaudeLiveListingChanged: RpcEventSubscription<ClaudeLiveListingState>;

	constructor(
		private readonly container: Container,
		buffer?: EventVisibilityBuffer,
		tracker?: SubscriptionTracker,
	) {
		this.onAgentsChanged = createRpcEventSubscription<AgentInfo[]>(
			buffer,
			'agentsChanged',
			'save-last',
			buffered => {
				return Disposable.from(
					configuration.onDidChange(e => {
						if (configuration.changed(e, 'ai.defaultAgent')) {
							void this.getAgents().then(buffered);
						}
					}),
					onDidChangeContext(key => {
						if (key === 'gitlens:gk:cli:installed' || key === 'gitlens:agents:enabled') {
							void this.getAgents().then(buffered);
						}
					}),
					this.container.agents.onDidChangeAgents(() => {
						void this.getAgents().then(buffered);
					}),
					this.subscribeAcrossAgentStatusSwaps(
						agentStatus =>
							agentStatus.onDidChangeHooksInstallState(() => {
								void this.getAgents().then(buffered);
							}),
						() => void this.getAgents().then(buffered),
					),
				);
			},
			undefined,
			tracker,
		);

		this.onSessionsChanged = createRpcEventSubscription<AgentSessionState[]>(
			buffer,
			'agentSessionsChanged',
			'save-last',
			buffered =>
				this.subscribeAcrossAgentStatusSwaps(
					agentStatus => agentStatus.onDidChangeSessions(state => buffered(state)),
					// Push a fresh snapshot so subscribers see the new (or empty) sessions
					() => buffered(this.container.agentStatus?.getSerializedSessions() ?? []),
				),
			undefined,
			tracker,
		);

		this.onClaudeLiveListingChanged = createRpcEventSubscription<ClaudeLiveListingState>(
			buffer,
			'claudeLiveListingChanged',
			'save-last',
			buffered => {
				let last = this.getClaudeLiveListingStateCore();
				const update = () => {
					const state = this.getClaudeLiveListingStateCore();
					if (state.paused === last.paused && (!state.paused || (last.paused && state.path === last.path))) {
						return;
					}

					last = state;
					buffered(state);
				};

				return Disposable.from(
					this.container.storage.onDidChange(e => {
						if (e.type === 'global' && e.keys.includes('agents:claude:liveListing')) {
							update();
						}
					}),
					// KEEP: another window's write to global storage raises no change event here
					window.onDidChangeWindowState(e => {
						if (e.focused) {
							update();
						}
					}),
				);
			},
			undefined,
			tracker,
		);
	}

	/** Subscribes to a `container.agentStatus`-owned emitter, resubscribing whenever the container
	 *  swaps the service (it's created/disposed asynchronously) — a latched one-shot reference would
	 *  go deaf on the swap. `onSwap` runs after each rewire so the subscriber can re-seed. */
	private subscribeAcrossAgentStatusSwaps(
		subscribe: (agentStatus: NonNullable<Container['agentStatus']>) => Disposable,
		onSwap: () => void,
	): Disposable {
		let subscription: Disposable | undefined;

		const wire = () => {
			subscription?.dispose();
			const agentStatus = this.container.agentStatus;
			subscription = agentStatus != null ? subscribe(agentStatus) : undefined;
		};

		wire();
		const containerSubscription = this.container.onDidChangeAgentStatus(() => {
			wire();
			onSwap();
		});

		return Disposable.from(containerSubscription, {
			dispose: () => {
				subscription?.dispose();
			},
		});
	}

	getClaudeLiveListingState(): Promise<ClaudeLiveListingState> {
		return Promise.resolve(this.getClaudeLiveListingStateCore());
	}

	retryClaudeLiveListing(): Promise<boolean> {
		return this.container.claudeLiveListing?.retry() ?? Promise.resolve(false);
	}

	async openPrivacySecuritySettings(): Promise<void> {
		await openMacPrivacySecuritySettings();
	}

	private getClaudeLiveListingStateCore(): ClaudeLiveListingState {
		const path = this.container.claudeLiveListing?.pausedPath;
		return path != null ? { paused: true, path: path, canOpenPrivacySettings: isMac } : { paused: false };
	}

	/** Gets current live agent sessions. */
	getSessions(): Promise<AgentSessionState[]> {
		return Promise.resolve(this.container.agentStatus?.getSerializedSessions() ?? []);
	}

	/** Archives a tracked or transcript-backed terminal session through its owning provider. */
	archiveSession(sessionId: string, providerId?: string): Promise<boolean> {
		return this.container.agentStatus?.archiveSession(sessionId, providerId) ?? Promise.resolve(false);
	}

	/**
	 * Gets the past sessions a worktree can resume, most-recently-active first.
	 *
	 * Past sessions only — live sessions come from {@link getSessions}/{@link onSessionsChanged}
	 * instead, and a snapshot taken here would disagree with that push channel within seconds.
	 *
	 * Returns `undefined` when agents are unavailable (the org gate is off, or we're in a browser
	 * host, where no providers exist) as distinct from an empty result, which means the store simply
	 * holds nothing for this worktree. Callers cache the two differently.
	 *
	 * Tracked `ended` sessions are normalized into this same past-session result, so webview consumers
	 * have one history model and render path regardless of whether a provider still tracks the row.
	 */
	async getPastSessionsForWorktree(
		worktreePath: string,
		options?: { limit?: number },
		signal?: AbortSignal,
	): Promise<PastAgentSessionsResult | undefined> {
		signal?.throwIfAborted();

		const agents = this.container.agentStatus;
		if (agents == null) return undefined;

		const result = await agents.getPastSessions(worktreePath, { limit: options?.limit });
		signal?.throwIfAborted();

		return result;
	}

	/**
	 * Gets the on-demand enrichment (titles + first/last prompt) for one past session, resolved
	 * lazily when the past-session sheet opens. Returns `undefined` when agents are unavailable or
	 * the provider has nothing to add — the sheet just renders un-enriched in that case.
	 */
	async getPastSessionDetail(
		sessionId: string,
		providerId: string | undefined,
		cwd: string | undefined,
		signal?: AbortSignal,
	): Promise<PastAgentSessionDetail | undefined> {
		signal?.throwIfAborted();

		const agents = this.container.agentStatus;
		if (agents == null) return undefined;

		const result = await agents.getPastSessionDetail(sessionId, providerId, cwd);
		signal?.throwIfAborted();

		return result;
	}

	/**
	 * Agents for the Agents settings table, grouped-able by kind in the UI.
	 * Returns `[]` when the agents feature is org-disabled (matches the AI-state gate).
	 *
	 * Rows come from three sources: non-CLI descriptors (IDE chat, Claude extension) from the shared
	 * picker registry, every known CLI (detected and undetected, so the table can dim the undetected
	 * ones), and a single "Editors" row for the editor GitLens is actually running in.
	 */
	async getAgents(): Promise<AgentInfo[]> {
		if (!getContext('gitlens:agents:enabled', false)) return [];

		// Resolve the current IDE host once — its bundled MCP and hooks belong to a single row: the host's
		// chat row when it has one (folded in below), otherwise a standalone "Editors" row.
		const host = await getHostAppName();
		const hostAgentName = host != null ? toMcpInstallProvider(host) : undefined;
		// Read the agent list once; every CLI-derived field below comes from it. A detection failure still
		// returns the non-CLI rows, which never depend on the CLI, so they load alongside it
		const [all, descriptors] = await Promise.all([
			this.container.agents.getAll().catch((ex: unknown): readonly GkAgent[] => {
				Logger.error(ex, 'AgentsService', 'Unable to detect agents; listing only non-CLI agents');
				return [];
			}),
			getNonCliAgents(),
		]);
		const hostGkAgent = hostAgentName != null ? all.find(a => a.name === hostAgentName) : undefined;
		const hostHooks =
			hostGkAgent?.hooksSupported === true && areHooksOfferedForAgent(hostGkAgent.name)
				? {
						supported: true,
						installed: hostGkAgent.hooksInstalled,
						manualActivation: getManualActivationHint(hostGkAgent.name),
					}
				: undefined;
		const bundleCapable = this.container.gkMcp?.isRegistrationCapable ?? false;

		// The Claude Code Extension runs on the Claude Code CLI, so when that CLI is installed its MCP/hooks
		// state is reflected onto the extension row (read-only in the UI; managed from the CLI row).
		const claudeCli = all.find(a => a.name === 'claude-cli');
		const claudeCliInstalled = claudeCli?.detected === true;

		// Non-CLI rows (IDE chat, Claude extension) from the shared picker registry. The IDE-chat row IS
		// the current host, so fold the host's bundled MCP (rendered from AIState.mcp) and hooks onto it.
		let hasChatHost = false;
		const nonCli = descriptors.map((d): AgentInfo => {
			const info = toAgentInfo(d);
			if (d.kind === 'ide-chat') {
				hasChatHost = true;
				return { ...info, hooks: hostHooks, hooksAgentId: hostHooks != null ? hostAgentName : undefined };
			}

			if (d.kind === 'claude-extension' && claudeCliInstalled && claudeCli != null) {
				return {
					...info,
					mcp: { supported: claudeCli.mcpSupported, installed: claudeCli.mcpInstalled },
					hooks: {
						supported: claudeCli.hooksSupported,
						installed: claudeCli.hooksInstalled,
						// Mirrors whatever the claude-cli descriptor carries (undefined today) — this row
						// is read-only and must not fabricate its own activation state.
						manualActivation: getManualActivationHint(claudeCli.name),
					},
				};
			}

			return info;
		});

		// CLI rows: every known CLI, detected or not — the table dims undetected ones.
		const cli = all
			.filter(isCliAgent)
			.map(toCliAgentInfo)
			.sort((a, b) => a.label.localeCompare(b.label));

		// Editors: surface the current IDE host as its own row ONLY when it has no chat row to fold into.
		let editor: AgentInfo | undefined;
		if (!hasChatHost && hostAgentName != null && (hostHooks != null || bundleCapable)) {
			editor = {
				id: hostAgentName,
				label: hostGkAgent?.displayName || env.appName,
				kind: 'editor',
				detected: true,
				mcp: undefined,
				hooks: hostHooks,
			};
		}

		return [...nonCli, ...cli, ...(editor != null ? [editor] : [])];
	}
}
