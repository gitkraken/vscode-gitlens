import type { MessageItem } from 'vscode';
import { ConfigurationTarget, l10n, window } from 'vscode';
import type { HiddenRefPatternDisable } from '@gitlens/git/utils/hiddenRefs.utils.js';
import { getHiddenRefPatternDisable, normalizeHiddenRefPatterns } from '@gitlens/git/utils/hiddenRefs.utils.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getPresentableErrorMessage } from '../../../errors.js';
import { configuration } from '../../../system/-webview/configuration.js';

export interface ShowHiddenCommitsContext {
	waitForRebuild(hiddenRefsKey: string): Promise<boolean>;
	reveal(sha: string): Promise<void>;
}

function getHiddenRefPatternDisableForSettings(pattern: string): HiddenRefPatternDisable | undefined {
	const inspect = configuration.inspect('hiddenRefPatterns');
	return inspect != null ? getHiddenRefPatternDisable(inspect, pattern) : undefined;
}

export async function showHiddenCommits(
	sha: string,
	pattern: string,
	context: ShowHiddenCommitsContext,
): Promise<boolean> {
	const planned = getHiddenRefPatternDisableForSettings(pattern);
	if (planned == null) return false;

	const confirm: MessageItem = { title: l10n.t('Show Hidden Commits') };
	const result = await window.showWarningMessage(
		l10n.t('Show the commits hidden by {0}?', pattern),
		{
			modal: true,
			detail:
				planned.target === 'workspace'
					? l10n.t(
							"Every commit hidden by {0} will show again in the Commit Graph and in commit search. This is saved in this workspace's settings (.vscode/settings.json).",
							pattern,
						)
					: l10n.t(
							'Every commit hidden by {0} will show again in the Commit Graph and in commit search. This is saved in your user settings.',
							pattern,
						),
		},
		confirm,
	);
	if (result !== confirm) return false;

	const disable = getHiddenRefPatternDisableForSettings(pattern);
	if (disable?.target !== planned.target) return false;

	try {
		await configuration.update(
			'hiddenRefPatterns',
			disable.value,
			disable.target === 'workspace' ? ConfigurationTarget.Workspace : ConfigurationTarget.Global,
		);
	} catch (ex) {
		Logger.error(ex, 'showHiddenCommits');
		void window.showErrorMessage(l10n.t('Unable to show the hidden commits: {0}', getPresentableErrorMessage(ex)));
		return false;
	}

	const hiddenRefsKey = normalizeHiddenRefPatterns(configuration.get('hiddenRefPatterns')).key;
	void context
		.waitForRebuild(hiddenRefsKey)
		.then(built => (built ? context.reveal(sha) : undefined))
		.catch((ex: unknown) => Logger.error(ex, 'showHiddenCommits'));
	return true;
}
