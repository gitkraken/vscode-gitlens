/** Bitbucket Cloud writes this process dispatched without a known outcome, and their order per destination. */
export class BitbucketPullRequestWriteLedger {
	private readonly locks = new Map<string, Promise<void>>();
	private readonly unsettled = new Map<string, { mergeTaskId?: string }>();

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

	get(key: string): { mergeTaskId?: string } | undefined {
		return this.unsettled.get(key);
	}

	record(key: string, mergeTaskId?: string): void {
		this.unsettled.set(key, mergeTaskId !== undefined ? { mergeTaskId: mergeTaskId } : {});
	}

	settle(key: string, mergeTaskId?: string): void {
		const entry = this.unsettled.get(key);
		if (mergeTaskId !== undefined && entry?.mergeTaskId !== undefined && entry.mergeTaskId !== mergeTaskId) return;

		this.unsettled.delete(key);
	}
}
