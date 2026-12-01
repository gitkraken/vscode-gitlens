import { l10n } from 'vscode';
import type { GitOperationRunOptions } from '@gitlens/git/providers/operations.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { showGitErrorMessage } from '../../messages.js';

export const stagingRunOptions: GitOperationRunOptions = { indexLockWait: 'extended' };

export async function runStagingAction(
	action: (runOptions: GitOperationRunOptions) => Promise<void>,
	options?: { rethrow?: boolean },
): Promise<void> {
	try {
		await action(stagingRunOptions);
	} catch (ex) {
		if (isCancellationError(ex)) {
			if (options?.rethrow) throw ex;
			return;
		}

		void showStagingErrorWithRetry(ex as Error, action);

		if (options?.rethrow) throw ex;
	}
}

async function showStagingErrorWithRetry(
	ex: Error,
	action: (runOptions: GitOperationRunOptions) => Promise<void>,
): Promise<void> {
	const retry = { title: l10n.t('Retry') };
	const result = await showGitErrorMessage(ex, undefined, [retry]);
	if (result === retry) {
		await runStagingAction(action);
	}
}
