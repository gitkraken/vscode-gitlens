import * as assert from 'assert';
import {
	fitMiddleEllipsis,
	getBranchStatus,
	getChangesTotal,
	getProviderMarkAction,
	getRepoFoldText,
	middleEllipsis,
	repoFoldMinChars,
	shouldFoldRepoName,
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
				getProviderMarkAction({ url: url, integration: { connected: true } }, false),
				'openProvider',
			);
			assert.strictEqual(getProviderMarkAction({ url: url }, false), 'openProvider');
		});

		test('opens the popover when not connected', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: false } }, false),
				'openPopover',
			);
		});

		test('opens the popover without a provider or a provider url', () => {
			assert.strictEqual(getProviderMarkAction(undefined, false), 'openPopover');
			assert.strictEqual(getProviderMarkAction({ integration: { connected: true } }, false), 'openPopover');
		});

		test('opens the popover when the repo is folded into the mark', () => {
			assert.strictEqual(
				getProviderMarkAction({ url: url, integration: { connected: true } }, true),
				'openPopover',
			);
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
});
