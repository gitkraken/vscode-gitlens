import type { BitbucketUnsettledPullRequestWrite } from '../models/bitbucketPullRequestWrites.js';

export type BitbucketPullRequestWriteLedgerEntry = {
	write: BitbucketUnsettledPullRequestWrite;
	/** A create's preflight server time, before which its pull request cannot have been created. */
	createdNotBefore?: number;
};

/** Bitbucket Cloud writes this process dispatched without a known outcome, and their order per destination. */
export class BitbucketPullRequestWriteLedger {
	private readonly locks = new Map<string, Promise<void>>();
	private readonly unsettled = new Map<string, BitbucketPullRequestWriteLedgerEntry>();

	run<T>(key: string, fn: () => Promise<T>): Promise<T> {
		const run = (this.locks.get(key) ?? Promise.resolve()).then(fn);
		const settled = run.then(
			() => undefined,
			() => undefined,
		);
		this.locks.set(key, settled);
		void settled.then(() => {
			if (this.locks.get(key) === settled) {
				this.locks.delete(key);
			}
		});
		return run;
	}

	get(key: string): BitbucketPullRequestWriteLedgerEntry | undefined {
		return this.unsettled.get(key);
	}

	record(key: string, entry: BitbucketPullRequestWriteLedgerEntry): void {
		this.unsettled.set(key, entry);
	}

	/** Clears the entry on terminal evidence about the destination itself. */
	settle(key: string): void {
		this.unsettled.delete(key);
	}

	/** Clears the entry only when it is this merge task's. */
	settleMergeTask(key: string, mergeTaskId: string): void {
		const write = this.unsettled.get(key)?.write;
		if (write?.action !== 'merge' || write.mergeTaskId !== mergeTaskId) return;

		this.unsettled.delete(key);
	}

	/** Clears the entry only when it is this attempt's. */
	release(key: string, attemptId: string): boolean {
		if (this.unsettled.get(key)?.write.attemptId !== attemptId) return false;

		return this.unsettled.delete(key);
	}
}
