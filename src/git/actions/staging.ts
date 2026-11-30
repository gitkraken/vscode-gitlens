import { isIndexLockHeldError } from '@gitlens/git/errors.js';
import { Logger } from '@gitlens/utils/logger.js';
import { showIndexLockedMessage } from '../../messages.js';

/**
 * Runs a user-started index write, asking whether to retry when another process held `index.lock` for longer than
 * core's own retries wait. Core rethrows that failure so the caller can explain it; every other failure propagates
 * unchanged for its own handler.
 */
export async function runIndexWriteWithRetry(run: () => Promise<void> | undefined, label: string): Promise<void> {
	for (;;) {
		try {
			await run();
			return;
		} catch (ex) {
			if (!isIndexLockHeldError(ex)) throw ex;

			Logger.warn(`${label} failed because another process held index.lock; asking whether to retry`);
			if (!(await showIndexLockedMessage())) return;
		}
	}
}
