/**
 * Shared types that cross the RPC boundary.
 *
 * These are serializable data shapes used by multiple service interfaces.
 * Keep this file to pure type definitions — no runtime code.
 */

import type { GitTrackingUpstream } from '@gitlens/git/models/branch.js';
import type { GitDiffFileStats } from '@gitlens/git/models/diff.js';
import type { GitFileChangeShape, GitFileChangeStats } from '@gitlens/git/models/fileChange.js';
import type { GitPausedOperationStatus } from '@gitlens/git/models/pausedOperationStatus.js';
import type { RepositoryChange } from '@gitlens/git/models/repository.js';
import type { GkNotification, NotificationSettings, NotificationsStatus } from '@gitlens/notifications/models.js';
import type { Source, TelemetryEventData, TelemetryEvents } from '../../../constants.telemetry.js';
import type { AIModelScope } from '../../../plus/ai/aiProviderService.js';

// Re-export for webview-side consumers (avoids deep `../../../../git/` imports)
export type { RepositoryChange } from '@gitlens/git/models/repository.js';

// ============================================================
// File Show Options
// ============================================================

/**
 * Portable file-show options that cross the RPC boundary.
 * Mirrors the subset of VS Code's `TextDocumentShowOptions` used by webviews.
 */
export interface FileShowOptions {
	readonly viewColumn?: number;
	readonly preserveFocus?: boolean;
	readonly preview?: boolean;
}

/**
 * Arguments for opening a file set in VS Code's native multi-diff editor.
 *
 * `rhs === ''` means the right side is the working tree. The host forces multi-diff
 * regardless of the `views.openChangesInMultiDiffEditor` setting.
 *
 * `wip: true` forces per-file HEAD↔index↔working semantics regardless of `lhs`/`rhs`.
 * Use when the user is acting on their working tree directly (e.g. WIP details panel,
 * compare-mode scoped to the WIP pseudo-commit). Default (false/undefined) means the
 * standard `lhs → rhs` per-file diff; with `rhs === ''` the right side resolves to
 * the working tree (S&C-style cumulative diff against `lhs`).
 */
export interface OpenMultipleChangesArgs {
	readonly files: readonly GitFileChangeShape[];
	readonly repoPath: string;
	readonly lhs: string;
	readonly rhs: string;
	readonly wip?: boolean;
	readonly title?: string;
}

// ============================================================
// Serialized Types
// ============================================================

/**
 * Serialized repository info for RPC.
 */
export interface SerializedRepository {
	readonly id: string;
	readonly name: string;
	readonly path: string;
	readonly uri: string;
	readonly closed: boolean;
	readonly starred: boolean;
}

/**
 * Repository change event data.
 *
 * `changes` contains numeric values matching the `RepositoryChange` const enum.
 * Use the `repositoryChange` constants below for comparisons in webview code
 * (which can't import the enum from `repository.ts` without pulling in `vscode`).
 */
export interface RepositoryChangeEventData {
	readonly repoPath: string;
	readonly repoUri: string;
	readonly changes: RepositoryChange[];
}

/**
 * Commit selected event data (from EventBus).
 */
export interface CommitSelectedEventData {
	readonly repoPath: string;
	readonly sha: string;
	readonly interaction: 'active' | 'passive';
	readonly preserveFocus?: boolean;
}

/**
 * Organization settings relevant to webviews.
 */
export interface OrgSettings {
	readonly ai: boolean;
	readonly drafts: boolean;
}

/**
 * Aggregate repositories state for webviews.
 */
export interface RepositoriesState {
	readonly count: number;
	readonly openCount: number;
	readonly hasUnsafe: boolean;
	readonly trusted: boolean;
}

/**
 * Integration state info for RPC.
 * A simplified, serializable shape for cloud integration descriptors.
 */
export interface IntegrationStateInfo {
	readonly id: string;
	readonly name: string;
	readonly icon: string;
	readonly connected: boolean;
	readonly supports: string[];
	readonly requiresPro: boolean;
}

/**
 * Enriched integration change event data.
 * Fires with full integration state, not just a boolean.
 */
export interface IntegrationChangeEventData {
	readonly hasAnyConnected: boolean;
	readonly integrations: IntegrationStateInfo[];
}

/**
 * Serializable per-agent info for the Agents settings table.
 * `mcp`/`hooks` are present only for gkcli-provided CLI agents and hook-only editor agents;
 * Chat/Extension agents omit them. `editor` agents are hook-capable IDE agents (cursor, antigravity)
 * that aren't detected CLIs — they render under their own "Editors" section, with no Default radio
 * or MCP action; `detected` gates their dimmed "Not detected" treatment.
 */
export interface AgentInfo {
	readonly id: string;
	readonly label: string;
	readonly kind: 'ide-chat' | 'claude-extension' | 'cli' | 'editor';
	readonly detected?: boolean;
	readonly mcp?: { readonly supported: boolean; readonly installed: boolean };
	/** `manualActivation` mirrors `AgentCapabilities.manualActivation` (see
	 *  `packages/plus/agents/src/agentCapabilities.ts`) — an extra step the agent's host requires
	 *  before installed hooks actually fire, surfaced unconditionally whenever `installed` is true. */
	readonly hooks?: { readonly supported: boolean; readonly installed: boolean; readonly manualActivation?: string };
	/** For an IDE-host row that supports hooks, the gkcli agent name to target for hooks install/uninstall
	 *  (e.g. `cursor`) — this row's own `id` may be `ide-chat`. Absent when `id` is already the hooks target. */
	readonly hooksAgentId?: string;
}

export type ClaudeLiveListingState =
	| { readonly paused: false }
	| { readonly paused: true; readonly path: string; readonly canOpenPrivacySettings: boolean };

/**
 * Serializable AI model info.
 * A simplified shape that crosses the RPC boundary safely.
 */
export interface AiModelInfo {
	readonly id: string;
	readonly name: string;
	readonly provider: { readonly id: string; readonly name: string };
	/** Provider-supplied consumption-rate label (GitKraken AI only); undefined for other providers. */
	readonly consumptionRateLabel?: string;
}

/** Per-scope AI model selection for the Settings AI panel. */
export interface ScopedAiModelInfo {
	/** The operation this selection applies to. */
	readonly scope: AIModelScope;
	/** The model the scope will actually use — the override when set, otherwise the resolved default. */
	readonly model: AiModelInfo | undefined;
	/** True only when the scope has its own stored selection AND that selection is what resolved. */
	readonly isOverride: boolean;
}

/**
 * AI and MCP state for webview integrations UI.
 *
 * Consolidates AI enablement (setting + org) and MCP installation state
 * into a single object. MCP is nested under AI because MCP requires AI
 * to be enabled.
 */
export interface AIState {
	/** Whether AI is enabled via settings (`ai.enabled`). */
	readonly enabled: boolean;
	/** Whether AI is enabled by the organization. */
	readonly orgEnabled: boolean;
	/** MCP state, nested under AI since MCP requires AI to be enabled. */
	readonly mcp: {
		readonly bundled: boolean;
		/** True iff the running host can register the bundled MCP server (independent of the opt-in). */
		readonly capable: boolean;
		readonly settingEnabled: boolean;
		readonly installed: boolean;
	};
	/** AI hooks state — per hook-capable agent from `gk agents list`, plus aggregate flags. */
	readonly hooks: {
		/** Detected, hooks-supported agents (`detected && hooksSupported`). Empty when gkcli is missing. */
		readonly agents: readonly { readonly id: string; readonly displayName: string; readonly installed: boolean }[];
		/**
		 * True when at least one agent in `agents` lacks hooks (install action is relevant).
		 * Banners and the integrations-chip "Install" CTA gate on this; the uninstall CTA gates on `anyInstalled`.
		 */
		readonly canInstallHooks: boolean;
		/** True when at least one agent in `agents` has hooks installed. */
		readonly anyInstalled: boolean;
	};
	/**
	 * Currently-selected default coding agent (resolved from `gitlens.ai.defaultAgent`).
	 * Undefined when no default is set or the persisted agent is not currently available. When agent
	 * detection fails, the persisted id is kept unverified, labelled by the id itself.
	 */
	readonly defaultAgent: { readonly id: string; readonly label: string } | undefined;
}

/**
 * GitKraken AI weekly usage standing (allowance, consumption, reset). `limit === -1` means unlimited,
 * `limit === 0` means no allowance — never conflate the two.
 */
export interface AiUsageInfo {
	readonly limit: number;
	readonly used: number;
	readonly resetsOn: string;
	/**
	 * The organization's shared pool rollup, when the backend reports a usable one — 20% of every seat's
	 * weekly allowance funds it, which is why `limit` above reads below the plan's stated per-week figure.
	 * Same sentinels as `limit`.
	 */
	readonly organization?: { readonly used: number; readonly limit: number };
	/**
	 * This user's own consumption drawn from the shared organization pool — the slice of
	 * `organization.used` attributable to the current account, NOT a separate allowance and NOT part of
	 * `used` above. Lets the pool's bar separate this user's draw from the rest of the organization's.
	 */
	readonly sharedUsed?: number;
}

/**
 * The GitKraken notifications inbox. Unless `access` is `'signedIn'`, the rest is empty and nothing polls.
 */
export interface NotificationsInboxState {
	/**
	 * What a surface can show:
	 * - `'unavailable'` — the feature flag is off; show nothing
	 * - `'signedOut'` — the flag is on but there's no account, so no inbox; a surface may prompt to sign in
	 * - `'signedIn'` — the inbox is live (the rest of this state is the signed-in account's)
	 */
	readonly access: 'unavailable' | 'signedOut' | 'signedIn';
	/**
	 * Opaque; changes whenever the host starts a new inbox (sign-in or an account switch), so a surface
	 * can drop UI state (failures, fetched-once requests) that belonged to the previous one. `undefined` unless signed in
	 */
	readonly inboxId: number | undefined;
	readonly status: NotificationsStatus;
	/** Newest first */
	readonly items: GkNotification[];
	readonly hasMore: boolean;
	/** Unread among the loaded items */
	readonly unreadCount: number;
	/** `undefined` until fetched (see `getSettings()`) or restored from the cache */
	readonly settings: NotificationSettings | undefined;
	/** When the list was last fetched successfully (ms since the epoch) */
	readonly lastSyncedAt: number | undefined;
	/**
	 * A notification to scroll to and focus (a toast's View asked for it). Targets the Settings inbox only — a toast's
	 * View always opens Settings — which applies it once, then calls `consumeFocus()`. Other surfaces must ignore it
	 * (and never call `consumeFocus()`), or they'd steal the request from Settings.
	 */
	readonly focusNotificationId: string | undefined;
}

// ============================================================
// Commit Signature DTO
// ============================================================

/**
 * Serialized commit signature for RPC.
 * Used by repository service and commit details views.
 */
export interface CommitSignatureShape {
	status: 'good' | 'bad' | 'unknown' | 'expired' | 'revoked' | 'error';
	format?: 'gpg' | 'ssh' | 'x509' | 'openpgp';
	signer?: string;
	keyId?: string;
	fingerprint?: string;
	trustLevel?: 'ultimate' | 'full' | 'marginal' | 'never' | 'unknown';
	errorMessage?: string;
}

/**
 * Provider-resolved avatars for a commit, as serialized URI strings. Fetched off the critical path —
 * the core commit payload carries a synchronous cached-or-gravatar avatar, and this upgrades it.
 * `committer` is only set when the committer differs from the author.
 */
export interface CommitAvatarsShape {
	author?: string;
	committer?: string;
}

// ============================================================
// Git Model DTOs (serialized shapes for base RPC methods)
// ============================================================

/**
 * Serialized identity — Date becomes a timestamp over RPC.
 */
export interface SerializedGitIdentity {
	readonly name: string;
	readonly email: string | undefined;
	readonly date: number;
}

/**
 * Serialized commit for base RPC methods.
 *
 * View-specific services (e.g. CommitDetailsGitService) override the
 * base method with their own return type; this DTO types the default
 * implementation so the base class is not `unknown`.
 */
export interface SerializedGitCommit {
	readonly sha: string;
	readonly shortSha: string;
	readonly repoPath: string;
	readonly author: SerializedGitIdentity;
	readonly committer: SerializedGitIdentity;
	readonly parents: string[];
	readonly message: string | undefined;
	readonly summary: string;
	readonly stashNumber: string | undefined;
	readonly stashOnRef: string | undefined;
	readonly refType: 'revision' | 'stash';
}

/**
 * Serialized branch for base RPC methods.
 */
export interface SerializedGitBranch {
	readonly repoPath: string;
	readonly id: string;
	readonly name: string;
	readonly refName: string;
	readonly remote: boolean;
	readonly current: boolean;
	readonly date: number | undefined;
	readonly sha: string | undefined;
	readonly upstream: GitTrackingUpstream | undefined;
	readonly detached: boolean;
	readonly rebasing: boolean;
	readonly worktree: { readonly path: string; readonly isDefault: boolean } | false | undefined;
}

/**
 * Serialized file change — extends `GitFileChangeShape` with extra
 * data properties available on `GitFileChange` instances.
 */
export interface SerializedGitFileChange extends GitFileChangeShape {
	readonly previousSha?: string;
	readonly stats?: GitFileChangeStats;
}

// ============================================================
// Conflict Details Types
// ============================================================

/** One commit that changed a conflicted file on one side (merge-base → side ref). */
export interface ConflictDetailsCommit {
	readonly sha: string;
	readonly shortSha: string;
	readonly message: string;
	readonly author: string;
	readonly authorEmail?: string;
	readonly avatarUrl?: string;
	/** Committer identity (avatar overlay + hover) — set only when the committer differs from the author. */
	readonly committerAvatarUrl?: string;
	readonly committerName?: string;
	readonly committerEmail?: string;
	/** Committer date as epoch ms — set only when the committer differs from the author. */
	readonly committerDate?: number;
	/** Author date as epoch ms (webview renders via `new Date(date)`). */
	readonly date: number;
}

/** One side (current/incoming) of a conflict: its ref, how to render it, and the commits behind it. */
export interface ConflictDetailsSide {
	readonly ref: string;
	/** Whether the side resolves to a branch (render a branch pill) or a bare commit (sha pill). */
	readonly refKind: 'branch' | 'commit';
	/** Branch name (when `refKind === 'branch'`) or commit sha (when `'commit'`) for the pill. */
	readonly refName: string;
	readonly commits: readonly ConflictDetailsCommit[];
}

/** Per-side history + stage affordances for a conflicted file, for the graph WIP Conflict Details sheet. */
export interface ConflictDetails {
	readonly path: string;
	readonly status: string;
	/** False when no merge-base is available — per-side commit history can't be computed. */
	readonly hasMergeBase: boolean;
	readonly canStageCurrent: boolean;
	readonly canStageIncoming: boolean;
	readonly current: ConflictDetailsSide;
	readonly incoming: ConflictDetailsSide;
}

// ============================================================
// Working Tree / WIP Types
// ============================================================

/**
 * Lightweight WIP summary — diff stats, conflicts, and paused operation status.
 * Used by Home overview for per-branch WIP display.
 */
export interface WipSummary {
	readonly workingTreeState?: GitDiffFileStats;
	readonly hasConflicts?: boolean;
	readonly conflictsCount?: number;
	readonly pausedOpStatus?: GitPausedOperationStatus;
}

/**
 * Full working tree status — file list + summary.
 * Used by Commit Details for WIP file display, Timeline for pseudo-commits.
 */
export interface WipStatus {
	readonly branch: string;
	readonly files: SerializedGitFileChange[];
	readonly summary: Omit<WipSummary, 'pausedOpStatus'>;
}

/**
 * WIP file change — extends `GitFileChangeShape` with the unresolved conflict-marker count
 * (when the file is conflicted and the count is known).
 */
export interface WipFileChange extends GitFileChangeShape {
	conflictMarkers?: number;
}

/**
 * WIP change — branch + repository + changed files.
 * Used by Commit Details for WIP display, and by DraftsService for patch creation.
 */
export interface WipChange {
	branchName: string;
	repository: { name: string; path: string; uri: string };
	files: WipFileChange[];
	hasConflicts?: boolean;
	pausedOpStatus?: GitPausedOperationStatus;
	/** An automatic (AI) rebase session owns the paused rebase, so continuing should resume that run
	 *  rather than issue a plain `--continue` */
	aiRebaseActive?: boolean;
	/** A continue/skip is still running. `<op> --continue` blocks for as long as git's commit-message tab
	 *  stays open, so only the host knows when it ends — the bar can't time it. */
	pausedOpContinuing?: boolean;
}

// ============================================================
// Service Host Types
// ============================================================

/**
 * Minimal host interface for RPC services.
 *
 * Services only need a subset of `WebviewHost` — this avoids `WebviewHost<any>`
 * leaking through the RPC service layer.
 */
export interface RpcServiceHost {
	readonly id: string;
	readonly instanceId: string;
	sendTelemetryEvent(name: keyof TelemetryEvents, data?: TelemetryEventData, source?: Source): void;
}

// ============================================================
// RPC Result Types
// ============================================================

/**
 * Discriminated result type for RPC operations where error semantics matter.
 *
 * Use this instead of throwing when the webview needs to distinguish error
 * reasons. Supertalk only propagates error `message` across the boundary,
 * losing the `.is()` type guard pattern. Result types preserve discriminators.
 *
 * @example
 * ```typescript
 * // Service interface
 * explainCommit(sha: string): Promise<RpcResult<{ summary: string }, 'noAI' | 'rateLimited'>>;
 *
 * // Host implementation
 * return { value: { summary: '...' } };
 * return { error: { message: 'Rate limited', reason: 'rateLimited' } };
 *
 * // Webview consumer
 * const result = await services.explainCommit(sha);
 * if ('error' in result) {
 *   if (result.error.reason === 'rateLimited') { ... }
 * }
 * ```
 */
export type RpcResult<T, TReason extends string = string> =
	| { value: T; error?: never }
	| { error: { message: string; reason?: TReason }; value?: never };

// ============================================================
// Event Subscription Types
// ============================================================

/**
 * Unsubscribe function returned by event subscriptions.
 */
export type Unsubscribe = (() => void) | Promise<() => void>;

/**
 * Event subscription function signature.
 * Returns an unsubscribe function.
 */
export type RpcEventSubscription<T> = (handler: (data: T) => void) => Unsubscribe;
