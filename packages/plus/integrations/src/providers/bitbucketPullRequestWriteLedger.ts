export type UnsettledBitbucketPullRequestWrite = {
	/** The merge task Bitbucket named for a pending merge. */
	mergeTaskId?: string;
	/** The server time of the create's preflight, before which its pull request cannot have been created. */
	createdNotBefore?: number;
	/** The pull request a create's readable receipt named on its source branch. */
	pullRequestNumber?: number;
};

/** Bitbucket Cloud writes this process dispatched without a known outcome, and their order per destination. */
export class BitbucketPullRequestWriteLedger {
	private readonly locks = new Map<string, Promise<void>>();
	private readonly unsettled = new Map<string, UnsettledBitbucketPullRequestWrite>();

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

	get(key: string): UnsettledBitbucketPullRequestWrite | undefined {
		return this.unsettled.get(key);
	}

	record(key: string, write: UnsettledBitbucketPullRequestWrite): void {
		this.unsettled.set(key, write);
	}

	/** Clears the entry on terminal evidence about the destination itself. */
	settle(key: string): void {
		this.unsettled.delete(key);
	}

	/** Clears the entry only when it is this merge task's. */
	settleMergeTask(key: string, mergeTaskId: string): void {
		if (this.unsettled.get(key)?.mergeTaskId !== mergeTaskId) return;

		this.unsettled.delete(key);
	}
}
