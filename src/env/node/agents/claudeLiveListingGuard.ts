import { Logger } from '@gitlens/utils/logger.js';
import type { StoredClaudeLiveListingPause } from '../../../constants.storage.js';
import type { LiveClaudeSession, LiveClaudeSessionsResult } from './claudeSessionFile.js';

const consecutiveTimeoutsToPause = 2;
const pauseDurationMs = 24 * 60 * 60 * 1000;
const manualRetryTimeoutMs = 60 * 1000;

export interface ClaudeLiveListingGuardDependencies {
	getPause: () => StoredClaudeLiveListingPause | undefined;
	setPause: (pause: StoredClaudeLiveListingPause | undefined) => Promise<void>;
	getTimeouts: () => number;
	setTimeouts: (count: number) => Promise<void>;
	list: (timeoutMs?: number) => Promise<LiveClaudeSessionsResult>;
	resolvePath: () => Promise<string | undefined>;
	stat: (path: string) => Promise<{ ctimeMs: number } | undefined>;
	notify: (path: string) => void;
	refresh: () => Promise<void>;
	now: () => number;
}

export class ClaudeLiveListingGuard {
	private inflight: Promise<ReadonlyMap<string, LiveClaudeSession>> | undefined;
	private retrying: Promise<boolean> | undefined;

	constructor(private readonly deps: ClaudeLiveListingGuardDependencies) {}

	get pausedPath(): string | undefined {
		return this.deps.getPause()?.path;
	}

	list(): Promise<ReadonlyMap<string, LiveClaudeSession>> {
		this.inflight ??= this.listCore().finally(() => (this.inflight = undefined));
		return this.inflight;
	}

	retry(): Promise<boolean> {
		this.retrying ??= this.retryCore().finally(() => (this.retrying = undefined));
		return this.retrying;
	}

	private async retryCore(): Promise<boolean> {
		const result = await this.deps.list(manualRetryTimeoutMs);
		if (!result.unanswered) {
			await this.recover();
			await this.deps.refresh();
			return true;
		}

		await this.pause(result.path, 'retry');
		return false;
	}

	private async listCore(): Promise<ReadonlyMap<string, LiveClaudeSession>> {
		const pause = this.deps.getPause();
		if (pause != null && !(await this.canAttempt(pause))) return new Map();

		const result = await this.deps.list();
		if (!result.unanswered) {
			await this.recover();
			return result.sessions;
		}

		const timeouts = this.deps.getTimeouts() + 1;
		await this.deps.setTimeouts(timeouts);
		if (pause != null) {
			await this.pause(result.path, 'repause');
		} else if (timeouts >= consecutiveTimeoutsToPause) {
			await this.pause(result.path, 'trip');
		}
		return result.sessions;
	}

	private async canAttempt(pause: StoredClaudeLiveListingPause): Promise<boolean> {
		if (this.deps.now() - pause.pausedAt >= pauseDurationMs) return true;

		const path = await this.deps.resolvePath();
		if (path !== pause.path) return true;

		const stats = await this.deps.stat(path);
		return stats != null && stats.ctimeMs !== pause.ctimeMs;
	}

	private async recover(): Promise<void> {
		if (this.deps.getTimeouts() !== 0) {
			await this.deps.setTimeouts(0);
		}
		if (this.deps.getPause() != null) {
			await this.deps.setPause(undefined);
		}
	}

	private async pause(path: string | undefined, reason: 'trip' | 'repause' | 'retry'): Promise<void> {
		const previous = this.deps.getPause();
		path ??= previous?.path;
		if (path == null) return;

		const notify = reason === 'trip' && previous?.notified !== true;
		if (reason === 'trip') {
			Logger.warn(
				`ClaudeLiveListingGuard: pausing 'claude agents --json' after it didn't answer twice (${path})`,
			);
		}

		const stats = await this.deps.stat(path);
		await this.deps.setPause({
			path: path,
			ctimeMs: stats?.ctimeMs ?? 0,
			pausedAt: this.deps.now(),
			notified: notify || reason === 'retry' || previous?.notified === true,
		});

		if (notify) {
			this.deps.notify(path);
		}
	}
}
