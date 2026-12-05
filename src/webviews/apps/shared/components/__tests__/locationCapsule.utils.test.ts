import * as assert from 'assert';
import {
	fitBranchName,
	fitMiddleEllipsis,
	fitTailEllipsis,
	getBranchStatus,
	getChangesTotal,
	getProviderMarkAction,
	getRepoFoldText,
	isMenuKey,
	middleEllipsis,
	repoFoldMinChars,
	shouldFoldRepoName,
	tailEllipsis,
} from '../locationCapsule.utils.js';

function fitsChars(max: number): (candidate: string) => boolean {
	return candidate => [...candidate].length <= max;
}

suite('Location Capsule Utils Test Suite', () => {
	suite('middleEllipsis', () => {
		test('keeps the start and the end, favoring the start', () => {
			assert.strictEqual(middleEllipsis('feature/checkout-redesign', 10), 'featu…esign');
			assert.strictEqual(middleEllipsis('feature/checkout-redesign', 9), 'featu…sign');
		});

		test('keeps a leading ticket number and the trailing word', () => {
			assert.strictEqual(middleEllipsis('bug/4802-graph-header-flickers', 16), 'bug/4802…flickers');
		});

		test('returns the text unchanged when it keeps every character', () => {
			assert.strictEqual(middleEllipsis('main', 4), 'main');
			assert.strictEqual(middleEllipsis('main', 10), 'main');
		});

		test('keeps only the first character when one is kept', () => {
			assert.strictEqual(middleEllipsis('feature/x', 1), 'f…');
		});

		test('returns an empty string when nothing is kept', () => {
			assert.strictEqual(middleEllipsis('feature/x', 0), '');
			assert.strictEqual(middleEllipsis('feature/x', -1), '');
		});

		test('never splits a surrogate pair', () => {
			assert.strictEqual(middleEllipsis('🚀rocket-launch🚀', 4), '🚀r…h🚀');
		});
	});

	suite('fitMiddleEllipsis', () => {
		test('returns the whole text when it fits', () => {
			assert.strictEqual(fitMiddleEllipsis('main', fitsChars(4)), 'main');
		});

		test('returns the longest middle-truncated form that fits', () => {
			const fitted = fitMiddleEllipsis('feature/checkout-redesign', fitsChars(11));
			assert.strictEqual(fitted, 'featu…esign');
			assert.strictEqual([...fitted].length, 11);
		});

		test('returns an empty string when no form fits', () => {
			assert.strictEqual(fitMiddleEllipsis('feature/checkout-redesign', fitsChars(1)), '');
			assert.strictEqual(
				fitMiddleEllipsis('feature/checkout-redesign', () => false),
				'',
			);
		});

		test('falls back to the single-character form when only it fits', () => {
			assert.strictEqual(fitMiddleEllipsis('feature/checkout-redesign', fitsChars(2)), 'f…');
		});

		test('returns an empty text unchanged without measuring', () => {
			let measured = false;
			assert.strictEqual(
				fitMiddleEllipsis('', () => {
					measured = true;
					return false;
				}),
				'',
			);
			assert.strictEqual(measured, false);
		});

		test('never returns a form wider than the room', () => {
			const name = 'bug/4802-graph-header-branch-name-flickers-on-resize';
			for (let room = 0; room <= name.length + 1; room++) {
				const fitted = fitMiddleEllipsis(name, fitsChars(room));
				assert.ok([...fitted].length <= room, `room ${room} got "${fitted}"`);
			}
		});
	});

	suite('tailEllipsis', () => {
		test('keeps the end behind a leading ellipsis', () => {
			assert.strictEqual(tailEllipsis('feature/checkout-redesign', 8), '…redesign');
			assert.strictEqual(tailEllipsis('feature/checkout-redesign', 4), '…sign');
		});

		test('returns the text unchanged when it keeps every character', () => {
			assert.strictEqual(tailEllipsis('main', 4), 'main');
			assert.strictEqual(tailEllipsis('main', 10), 'main');
		});

		test('returns an empty string when nothing is kept', () => {
			assert.strictEqual(tailEllipsis('feature/x', 0), '');
		});

		test('never splits a surrogate pair', () => {
			assert.strictEqual(tailEllipsis('a/🚀rocket🚀', 2), '…t🚀');
		});
	});

	suite('fitTailEllipsis', () => {
		test('returns the longest tail-truncated form that fits', () => {
			const fitted = fitTailEllipsis('feature/checkout-redesign', fitsChars(9));
			assert.strictEqual(fitted, '…redesign');
		});

		test('returns an empty string when no form fits', () => {
			assert.strictEqual(fitTailEllipsis('feature/x', fitsChars(0)), '');
		});
	});

	suite('fitBranchName', () => {
		const name = 'feature/checkout-redesign';

		test('returns the name unchanged when it fits', () => {
			assert.strictEqual(fitBranchName(name, fitsChars(name.length)), name);
			assert.strictEqual(fitBranchName('main', fitsChars(4)), 'main');
		});

		test('keeps the end of a name with a slash at several widths', () => {
			assert.strictEqual(fitBranchName(name, fitsChars(18)), '…checkout-redesign');
			assert.strictEqual(fitBranchName(name, fitsChars(9)), '…redesign');
			assert.strictEqual(fitBranchName(name, fitsChars(8)), '…edesign');
			assert.strictEqual(fitBranchName(name, fitsChars(5)), '…sign');
		});

		test('keeps the end of the last segment when even it does not fit', () => {
			assert.strictEqual(fitBranchName(name, fitsChars(3)), '…gn');
			assert.strictEqual(fitBranchName(name, fitsChars(2)), '…n');
		});

		test('returns an empty string when nothing fits', () => {
			assert.strictEqual(fitBranchName(name, fitsChars(1)), '');
			assert.strictEqual(
				fitBranchName(name, () => false),
				'',
			);
		});

		test('middle-truncates a name without a slash', () => {
			assert.strictEqual(fitBranchName('release-2026', fitsChars(7)), 'rel…026');
			assert.strictEqual(fitBranchName('(08b134b...)', fitsChars(6)), '(08….)');
		});

		test('treats a leading or trailing slash as no slash', () => {
			assert.strictEqual(fitBranchName('feature/', fitsChars(5)), 'fe…e/');
			assert.strictEqual(fitBranchName('/feature', fitsChars(5)), '/f…re');
		});

		test('keeps the end of a name with empty inner segments', () => {
			assert.strictEqual(fitBranchName('a//redesign', fitsChars(5)), '…sign');
		});

		test('keeps the end of a name with a slash and a trailing slash', () => {
			assert.strictEqual(fitBranchName('feature/redesign/', fitsChars(6)), '…sign/');
		});
	});

	suite('repo fold rule', () => {
		test('the fold text is the first 8 characters plus an ellipsis', () => {
			assert.strictEqual(repoFoldMinChars, 8);
			assert.strictEqual(getRepoFoldText('vscode-gitlens'), 'vscode-g…');
			assert.strictEqual(getRepoFoldText('storefront'), 'storefro…');
		});

		test('a name of 8 characters or fewer must show whole', () => {
			assert.strictEqual(getRepoFoldText('gitlens!'), 'gitlens!');
			assert.strictEqual(getRepoFoldText('repo'), 'repo');
		});

		test('folds when fewer than 8 characters would show', () => {
			assert.strictEqual(shouldFoldRepoName('vscode-gitlens', fitsChars(8)), true);
			assert.strictEqual(shouldFoldRepoName('vscode-gitlens', fitsChars(9)), false);
		});

		test('folds a short name only when it would be cut at all', () => {
			assert.strictEqual(shouldFoldRepoName('repo', fitsChars(4)), false);
			assert.strictEqual(shouldFoldRepoName('repo', fitsChars(3)), true);
		});
	});

	suite('getProviderMarkAction', () => {
		const url = 'https://github.com/acme/storefront';

		test('opens the provider when connected or without integration support', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: true } }, false, false),
				'openProvider',
			);
			assert.strictEqual(getProviderMarkAction({ url: url }, false, false), 'openProvider');
		});

		test('opens the popover when not connected', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: false } }, false, false),
				'openPopover',
			);
		});

		test('opens the popover without a provider or a provider url', () => {
			assert.strictEqual(getProviderMarkAction(undefined, false, false), 'openPopover');
			assert.strictEqual(
				getProviderMarkAction({ integration: { connected: true } }, false, false),
				'openPopover',
			);
		});

		test('opens the popover when the repo is folded into the mark', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: true } }, true, false),
				'openPopover',
			);
		});

		test('opens the popover when the default remote needs setup, even when another remote resolves', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: true } }, false, true),
				'openPopover',
			);
			assert.strictEqual(getProviderMarkAction({ url: url }, false, true), 'openPopover');
			assert.strictEqual(getProviderMarkAction(undefined, false, true), 'openPopover');
		});
	});

	suite('getBranchStatus', () => {
		const upstream = { missing: false };

		test('is undefined without a branch', () => {
			assert.strictEqual(getBranchStatus(undefined, { ahead: 0, behind: 0 }), undefined);
		});

		test('reads detached and local branches without tracking', () => {
			assert.strictEqual(getBranchStatus({ detached: true }, undefined), 'detached');
			assert.strictEqual(getBranchStatus({}, undefined), 'local');
		});

		test('reads a missing upstream', () => {
			assert.strictEqual(
				getBranchStatus({ upstream: { missing: true } }, { ahead: 1, behind: 1 }),
				'missingUpstream',
			);
		});

		test('reads the tracking state', () => {
			assert.strictEqual(getBranchStatus({ upstream: upstream }, { ahead: 2, behind: 1 }), 'diverged');
			assert.strictEqual(getBranchStatus({ upstream: upstream }, { ahead: 2, behind: 0 }), 'ahead');
			assert.strictEqual(getBranchStatus({ upstream: upstream }, { ahead: 0, behind: 1 }), 'behind');
			assert.strictEqual(getBranchStatus({ upstream: upstream }, { ahead: 0, behind: 0 }), 'upToDate');
		});

		test('is undefined with an upstream but no tracking yet', () => {
			assert.strictEqual(getBranchStatus({ upstream: upstream }, undefined), undefined);
		});

		test('reads a remote branch', () => {
			assert.strictEqual(
				getBranchStatus({ remote: true, upstream: upstream }, { ahead: 0, behind: 0 }),
				'remote',
			);
		});
	});

	suite('getChangesTotal', () => {
		test('sums every kind of change', () => {
			assert.strictEqual(getChangesTotal({ added: 1, modified: 2, deleted: 3, renamed: 4 }), 10);
			assert.strictEqual(getChangesTotal({ added: 1, modified: 1, deleted: 0 }), 2);
		});

		test('is zero for a clean or unknown tree', () => {
			assert.strictEqual(getChangesTotal({ added: 0, modified: 0, deleted: 0 }), 0);
			assert.strictEqual(getChangesTotal(undefined), 0);
		});
	});

	suite('isMenuKey', () => {
		const key = (k: string, modifiers?: { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }) => ({
			key: k,
			altKey: modifiers?.alt ?? false,
			ctrlKey: modifiers?.ctrl ?? false,
			metaKey: modifiers?.meta ?? false,
			shiftKey: modifiers?.shift ?? false,
		});

		test('matches the menu key and Shift+F10', () => {
			assert.strictEqual(isMenuKey(key('ContextMenu')), true);
			assert.strictEqual(isMenuKey(key('F10', { shift: true })), true);
		});

		test('rejects F10 alone, Shift+menu key and the arrows', () => {
			assert.strictEqual(isMenuKey(key('F10')), false);
			assert.strictEqual(isMenuKey(key('ContextMenu', { shift: true })), false);
			assert.strictEqual(isMenuKey(key('ArrowDown')), false);
		});

		test('rejects either key with Alt, Ctrl or Cmd held', () => {
			assert.strictEqual(isMenuKey(key('ContextMenu', { alt: true })), false);
			assert.strictEqual(isMenuKey(key('ContextMenu', { ctrl: true })), false);
			assert.strictEqual(isMenuKey(key('F10', { shift: true, meta: true })), false);
		});
	});
});
