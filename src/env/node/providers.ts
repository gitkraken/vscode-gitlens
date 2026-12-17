import { stat } from 'fs/promises';
import { hostname } from 'os';
import { dirname, resolve } from 'path';
import { workspace } from 'vscode';
import { GkAgentProvider } from '@gitlens/agents/providers/gkAgentProvider.js';
import { Git } from '@gitlens/git-cli/exec/git.js';
import { findGitPath } from '@gitlens/git-cli/exec/locator.js';
import type { Cache } from '@gitlens/git/cache.js';
import type { GitProvider } from '@gitlens/git/providers/provider.js';
import type { GitResult, GitRunOptions } from '@gitlens/git/run.types.js';
import type { UnifiedDisposable } from '@gitlens/utils/disposable.js';
import { isMac } from '@gitlens/utils/env/node/platform.js';
import { Logger } from '@gitlens/utils/logger.js';
import { normalizePath } from '@gitlens/utils/path.js';
import type { AgentSessionProvider } from '../../agents/provider.js';
import { getAgentExtension } from '../../agents/utils/-webview/agentExtensions.js';
import { resumeAgentSessionInTerminal } from '../../agents/utils/-webview/agentResume.js';
import type { StoredClaudeLiveListingState } from '../../constants.storage.js';
import type { Container } from '../../container.js';
import { BranchCleanupService } from '../../git/branchCleanupService.js';
import type { GlGitProvider } from '../../git/gitProvider.js';
import type { RepositoryLocationProvider } from '../../git/location/repositorylocationProvider.js';
import { showClaudeLiveListingBlockedWarningMessage } from '../../messages.js';
import type { SharedGkStorageLocationProvider } from '../../plus/repos/sharedGkStorageLocationProvider.js';
import type { GkWorkspacesSharedStorageProvider } from '../../plus/workspaces/workspacesSharedStorageProvider.js';
import { configuration } from '../../system/-webview/configuration.js';
import { loadChunk } from '../../system/-webview/loadChunk.js';
import type { TelemetryService } from '../../telemetry/telemetry.js';
import { activityDecayToMs } from '../../webviews/plus/graph/graphWebview.utils.js';
// import { GitHubGitProvider } from '../../plus/github/githubGitProvider';
import { ClaudeLiveListingGuard } from './agents/claudeLiveListingGuard.js';
import { GlCliGitProvider } from './git/cliGitProvider.js';
import { VslsGitProvider } from './git/vslsGitProvider.js';
import { GkCliService } from './gk/cli/gkCliService.js';
import { runCLICommand } from './gk/cli/utils.js';
import { GkMcpService } from './gk/mcp/gkMcpService.js';

export type { BranchCleanupService } from '../../git/branchCleanupService.js';
export type { ClaudeLiveListingGuard } from './agents/claudeLiveListingGuard.js';
export type { GkCliService } from './gk/cli/gkCliService.js';
export type { GkMcpService } from './gk/mcp/gkMcpService.js';
import { LocalRepositoryLocationProvider } from './gk/localRepositoryLocationProvider.js';
import { LocalSharedGkStorageLocationProvider } from './gk/localSharedGkStorageLocationProvider.js';
import { LocalGkWorkspacesSharedStorageProvider } from './gk/localWorkspacesSharedStorageProvider.js';

// Lightweight Git instance for VSLS host — only used for Live Share command proxying.
// The primary Git execution path is inside CliGitProvider (created by LocalGitProvider).
let vslsGitInstance: Git | undefined;
function ensureVslsGit() {
	if (vslsGitInstance == null) {
		const locator = () => findGitPath(configuration.getCore('git.path'));
		vslsGitInstance = new Git(locator, {
			isTrusted: () => workspace.isTrusted,
		});
	}
	return vslsGitInstance;
}

export function git(
	_container: Container,
	options: GitRunOptions,
	...args: any[]
): Promise<GitResult<string | Buffer>> {
	return ensureVslsGit().run(options, ...args);
}

export async function getSupportedGitProviders(
	container: Container,
	cache: Cache,
	register: (provider: GitProvider, canHandle: (repoPath: string) => boolean) => UnifiedDisposable,
): Promise<GlGitProvider[]> {
	const providers: GlGitProvider[] = [
		new GlCliGitProvider(container, cache, register),
		new VslsGitProvider(container, cache, register),
	];

	if (configuration.get('virtualRepositories.enabled')) {
		providers.push(
			new (
				await loadChunk(
					() =>
						import(
							/* webpackChunkName: "integrations" */ '../../plus/integrations/host/providers/githubGitProvider.js'
						),
				)
			).GlGitHubGitProvider(container, cache, register),
		);
	}

	return providers;
}

export function getSharedGKStorageLocationProvider(container: Container): SharedGkStorageLocationProvider {
	return new LocalSharedGkStorageLocationProvider(container);
}

export function getSupportedRepositoryLocationProvider(
	container: Container,
	sharedStorage: SharedGkStorageLocationProvider,
): RepositoryLocationProvider {
	return new LocalRepositoryLocationProvider(container, sharedStorage);
}

export function getSupportedWorkspacesStorageProvider(
	container: Container,
	sharedStorage: SharedGkStorageLocationProvider,
): GkWorkspacesSharedStorageProvider {
	return new LocalGkWorkspacesSharedStorageProvider(container, sharedStorage);
}

export function getGkCliService(container: Container): GkCliService {
	return new GkCliService(container);
}

export function getGkMcpService(container: Container, gkCli: GkCliService): GkMcpService {
	return new GkMcpService(container, gkCli);
}

export function getBranchCleanupService(container: Container): BranchCleanupService {
	return new BranchCleanupService(container);
}

export function getClaudeLiveListingGuard(container: Container): ClaudeLiveListingGuard {
	const loadClaudeSessionFile = () => import(/* webpackChunkName: "agents" */ '@env/agents/claudeSessionFile.js');

	const host = hostname();
	const updateClaudeListingState = (update: Partial<StoredClaudeLiveListingState>): Promise<void> => {
		const states = container.storage.get('agents:claude:liveListing') ?? {};
		return container.storage.store('agents:claude:liveListing', {
			...states,
			[host]: { ...(states[host] ?? { timeouts: 0 }), ...update },
		});
	};
	const showClaudeBlocked = (guard: ClaudeLiveListingGuard, path: string): void => {
		void showClaudeLiveListingBlockedWarningMessage(path, () => {
			void guard.retry().then(recovered => {
				if (!recovered) {
					showClaudeBlocked(guard, path);
				}
			});
		});
	};

	const claudeLiveListingGuard: ClaudeLiveListingGuard = new ClaudeLiveListingGuard({
		getPause: () => container.storage.get('agents:claude:liveListing')?.[host]?.pause,
		setPause: pause => updateClaudeListingState({ pause: pause }),
		getTimeouts: () => container.storage.get('agents:claude:liveListing')?.[host]?.timeouts ?? 0,
		setTimeouts: count => updateClaudeListingState({ timeouts: count }),
		list: async timeoutMs => (await loadClaudeSessionFile()).getLiveClaudeSessions(undefined, timeoutMs),
		resolvePath: async () => (await loadClaudeSessionFile()).resolveClaudeExecutablePath(),
		stat: async path => {
			try {
				const { ctimeMs } = await stat(path);
				return { ctimeMs: ctimeMs };
			} catch {
				return undefined;
			}
		},
		notify: path => {
			if (!isMac) return;

			showClaudeBlocked(claudeLiveListingGuard, path);
		},
		refresh: async () => {
			await container.agentStatus?.refresh();
		},
		now: () => Date.now(),
	});
	return claudeLiveListingGuard;
}

export function getAgentSessionProviders(container: Container): AgentSessionProvider[] {
	return [
		new GkAgentProvider({
			ipc: container.ipc,
			getActivityDecayMs: () =>
				activityDecayToMs(configuration.get('graph.experimental.visualizations.activityDecay') ?? '5m'),
			onSessionStarted: provider =>
				container.telemetry.sendEvent('agents/session/started', { 'agent.provider': provider }),
			onSessionEnded: provider =>
				container.telemetry.sendEvent('agents/session/ended', { 'agent.provider': provider }),
			onPermissionResolved: info =>
				container.telemetry.sendEvent('agents/permission/resolved', {
					'agent.provider': info.provider,
					'permission.tool': info.tool,
					'permission.decision': info.decision,
				}),
			onSyncDiscrepancy: info =>
				container.telemetry.sendEvent('agents/session/syncDiscrepancy', {
					'agent.provider': info.provider,
					'sync.discovered': info.discovered,
					'sync.missing': info.missing,
					'sync.polled': info.polled,
					'sync.tracked': info.tracked,
				}),
			onBranchAgentActivity: cwd => {
				const repo = container.git.getRepository(cwd);
				if (repo != null) {
					queueMicrotask(() => repo.git.branches.onCurrentBranchAgentActivity?.());
				}
			},
			runCLICommand: (args, opts) => runCLICommand(args, opts),
			getLiveAgentSessions: () => container.claudeLiveListing?.list() ?? Promise.resolve(new Map()),
			revealSession: sessionId => container.agentStatus?.revealSession(sessionId) ?? Promise.resolve(false),
			getResumeTargets: (providerId, cwd) =>
				container.agentStatus?.getResumeTargets(providerId, cwd) ?? ['terminal'],
			resumeSession: async (providerId, sessionId, cwd, target, name) => {
				if (target === 'extension') {
					const extension = getAgentExtension(providerId);
					if (extension != null && (await extension.openSession(sessionId))) return 'extension';

					Logger.warn(
						`getAgentSessionProviders.resumeSession: extension open failed for ${providerId} session ${sessionId}; falling back to terminal`,
					);
				}

				const resumed = await resumeAgentSessionInTerminal(
					{ providerId: providerId, id: sessionId, cwd: cwd, name: name },
					container,
				);
				return resumed ? 'terminal' : false;
			},
			resolveGitInfo: async cwd => {
				// Fast path: cwd is in an already-loaded repo — fully synchronous, no shell calls.
				const repo = container.git.getRepository(cwd);
				if (repo != null) {
					return {
						repoRoot: repo.isWorktree && repo.commonPath ? repo.commonPath : repo.path,
						isWorktree: repo.isWorktree,
						worktreePath: repo.path,
					};
				}

				// Cold path: cwd is outside any loaded repo. validateRepo runs ONE combined
				// `git rev-parse` via the package's `config.getRepositoryInfo`, with no
				// repo-registration side effects. Routes through the same provider lookup
				// the rest of the host uses, so safe-path handling is consistent.
				const info = await container.git.validateRepo(cwd);
				if (!info.valid || !info.safe) return undefined;

				const isWorktree = info.commonGitDir != null && info.commonGitDir !== info.gitDir;
				return {
					repoRoot: normalizePath(
						isWorktree && info.commonGitDir ? dirname(resolve(cwd, info.commonGitDir)) : info.repoPath,
					),
					isWorktree: isWorktree,
					worktreePath: normalizePath(info.repoPath),
				};
			},
		}),
	];
}

let _telemetryService: TelemetryService | undefined;
export function getTelementryService(): TelemetryService | undefined {
	return _telemetryService;
}

export function setTelemetryService(service: TelemetryService): void {
	_telemetryService = service;
}
