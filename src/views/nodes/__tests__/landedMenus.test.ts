import * as assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extensions } from 'vscode';

type MenuEntry = { when?: string; group?: string };
type Contributions = { commands: Record<string, { menus?: Record<string, MenuEntry[]> }> };

let contributions: Contributions | undefined;
function getContributions(): Contributions {
	if (contributions == null) {
		const extensionPath = extensions.getExtension('eamodio.gitlens')!.extensionPath;
		contributions = JSON.parse(readFileSync(join(extensionPath, 'contributions.json'), 'utf8')) as Contributions;
	}
	return contributions;
}

function getViewItemRegexes(command: string, prefix: string, placement: 'inline' | 'menu'): RegExp[] {
	const entries = getContributions().commands[command]?.menus?.['view/item/context'] ?? [];
	return entries.flatMap(e => {
		if ((e.group === 'inline') !== (placement === 'inline')) return [];

		const source = /viewItem =~ \/(.+?)\/(?: |$)/.exec(e.when ?? '')?.[1];
		return source?.startsWith(prefix) ? [new RegExp(source)] : [];
	});
}

function getViewItemRegex(
	command: string,
	item: 'branch' | 'worktree' | 'pullrequest',
	placement: 'inline' | 'menu',
): RegExp {
	const matches = getViewItemRegexes(command, `gitlens:${item}\\b`, placement);
	assert.strictEqual(matches.length, 1, `expected one ${placement} ${item} entry for ${command}`);
	return matches[0];
}

function assertShown(regex: RegExp, contextValue: string, shown: boolean): void {
	assert.strictEqual(regex.test(contextValue), shown, `${regex.source} vs ${contextValue}`);
}

suite('views/landed menu when clauses', () => {
	suite('gitlens.publishBranch:views', () => {
		const command = 'gitlens.publishBranch:views';

		test('inline hides on a landed or upstream-gone branch', () => {
			const regex = getViewItemRegex(command, 'branch', 'inline');
			assertShown(regex, 'gitlens:branch+remotes', true);
			assertShown(regex, 'gitlens:branch+remotes+landed', false);
			assertShown(regex, 'gitlens:branch+remotes+upstreamGone', false);
			assertShown(regex, 'gitlens:branch+current+remotes+upstreamGone+landed+checkedout', false);
		});

		test('context menu still shows on a landed branch', () => {
			const regex = getViewItemRegex(command, 'branch', 'menu');
			assertShown(regex, 'gitlens:branch+remotes', true);
			assertShown(regex, 'gitlens:branch+remotes+upstreamGone', true);
			assertShown(regex, 'gitlens:branch+remotes+landed', true);
			assertShown(regex, 'gitlens:branch+remotes+upstreamGone+landed', true);
		});

		test('inline hides on a landed or upstream-gone worktree', () => {
			const regex = getViewItemRegex(command, 'worktree', 'inline');
			assertShown(regex, 'gitlens:worktree+branch+remotes', true);
			assertShown(regex, 'gitlens:worktree+active+branch+remotes+landed', false);
			assertShown(regex, 'gitlens:worktree+branch+remotes+upstreamGone', false);
		});

		test('context menu still shows on a landed worktree', () => {
			const regex = getViewItemRegex(command, 'worktree', 'menu');
			assertShown(regex, 'gitlens:worktree+branch+remotes', true);
			assertShown(regex, 'gitlens:worktree+branch+remotes+upstreamGone', true);
			assertShown(regex, 'gitlens:worktree+branch+remotes+upstreamGone+landed', true);
		});
	});

	for (const placement of ['inline', 'menu'] as const) {
		test(`gitlens.createPullRequest:views ${placement} ${placement === 'inline' ? 'hides' : 'still shows'} on landed branches and worktrees`, () => {
			const command = 'gitlens.createPullRequest:views';
			const shownWhenLanded = placement === 'menu';

			const branch = getViewItemRegex(command, 'branch', placement);
			assertShown(branch, 'gitlens:branch+remotes+tracking', true);
			assertShown(branch, 'gitlens:branch+current+remotes+tracking+checkedout', true);
			assertShown(branch, 'gitlens:branch+current+remotes+tracking+landed+checkedout', shownWhenLanded);

			const worktree = getViewItemRegex(command, 'worktree', placement);
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking', true);
			assertShown(worktree, 'gitlens:worktree+active+branch+remotes+tracking+landed', shownWhenLanded);
		});
	}

	test('gitlens.ai.recomposeBranch:views still shows on landed branches and worktrees', () => {
		const command = 'gitlens.ai.recomposeBranch:views';

		const branch = getViewItemRegex(command, 'branch', 'menu');
		assertShown(branch, 'gitlens:branch+remotes+tracking', true);
		assertShown(branch, 'gitlens:branch+remotes+upstreamGone', true);
		assertShown(branch, 'gitlens:branch+remotes+tracking+landed', true);

		const worktree = getViewItemRegex(command, 'worktree', 'menu');
		assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking', true);
		assertShown(worktree, 'gitlens:worktree+branch+remotes+upstreamGone', true);
		assertShown(worktree, 'gitlens:worktree+branch+remotes+upstreamGone+landed', true);
	});

	suite('tree inline push and pull', () => {
		test('gitlens.views.push inline hides on a landed branch or worktree', () => {
			const branch = getViewItemRegex('gitlens.views.push', 'branch', 'inline');
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead', true);
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+landed', false);
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+behind', false);

			const worktree = getViewItemRegex('gitlens.views.push', 'worktree', 'inline');
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+ahead', true);
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+ahead+landed', false);
		});

		test('gitlens.views.push context menu still shows on a landed branch or worktree', () => {
			const branch = getViewItemRegex('gitlens.views.push', 'branch', 'menu');
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+landed', true);

			const worktree = getViewItemRegex('gitlens.views.push', 'worktree', 'menu');
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+ahead+landed', true);
		});

		test('gitlens.views.pull inline hides only on a diverged landed branch or worktree', () => {
			const branch = getViewItemRegex('gitlens.views.pull', 'branch', 'inline');
			assertShown(branch, 'gitlens:branch+remotes+tracking+behind', true);
			assertShown(branch, 'gitlens:branch+remotes+tracking+behind+landed', true);
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+behind', true);
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+behind+landed', false);

			const worktree = getViewItemRegex('gitlens.views.pull', 'worktree', 'inline');
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+behind', true);
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+behind+landed', true);
			assertShown(worktree, 'gitlens:worktree+branch+remotes+tracking+ahead+behind+landed', false);
		});

		test('gitlens.views.pull context menu still shows on a diverged landed branch or worktree', () => {
			const branch = getViewItemRegex('gitlens.views.pull', 'branch', 'menu');
			assertShown(branch, 'gitlens:branch+remotes+tracking+ahead+behind+landed', true);
		});
	});

	suite('tracking status rows', () => {
		const missing = 'gitlens:status:upstream:missing';
		const branchMissing = 'gitlens:status-branch:upstream:missing';

		test('gitlens.publishBranch:views status row hides on a landed missing row', () => {
			const [regex] = getViewItemRegexes('gitlens.publishBranch:views', 'gitlens:status', 'inline');
			assertShown(regex, `${missing}+remotes`, true);
			assertShown(regex, `${branchMissing}+remotes`, true);
			assertShown(regex, 'gitlens:status:upstream:none+remotes', true);
			assertShown(regex, `${missing}+remotes+landed`, false);
			assertShown(regex, `${branchMissing}+remotes+landed+worktree`, false);
		});

		test('gitlens.views.push inline hides on a landed ahead row', () => {
			const [regex] = getViewItemRegexes('gitlens.views.push', 'gitlens:status', 'inline');
			assertShown(regex, 'gitlens:status:upstream:ahead', true);
			assertShown(regex, 'gitlens:status-branch:upstream:ahead', true);
			assertShown(regex, 'gitlens:status:upstream:ahead+landed', false);
			assertShown(regex, 'gitlens:status-branch:upstream:ahead+landed', false);
		});

		test('gitlens.views.push and force push context menus show on a landed ahead row', () => {
			for (const command of ['gitlens.views.push', 'gitlens.views.pushWithForce']) {
				const [regex] = getViewItemRegexes(command, 'gitlens:status', 'menu');
				assertShown(regex, 'gitlens:status:upstream:ahead', true);
				assertShown(regex, 'gitlens:status:upstream:ahead+landed', true);
				assertShown(regex, 'gitlens:status:upstream:same', false);
			}
		});

		test('gitlens.createPullRequest:views menu shows on landed rows; inline hides on a landed same row', () => {
			const [menu] = getViewItemRegexes('gitlens.createPullRequest:views', 'gitlens:status', 'menu');
			assertShown(menu, 'gitlens:status:upstream:same', true);
			assertShown(menu, 'gitlens:status:upstream:ahead', true);
			assertShown(menu, 'gitlens:status:upstream:behind', true);
			assertShown(menu, 'gitlens:status:upstream:missing', false);
			assertShown(menu, 'gitlens:status:upstream:same+landed', true);
			assertShown(menu, 'gitlens:status:upstream:ahead+landed', true);

			const [inline] = getViewItemRegexes('gitlens.createPullRequest:views', 'gitlens:status', 'inline');
			assertShown(inline, 'gitlens:status:upstream:same', true);
			assertShown(inline, 'gitlens:status:upstream:same+landed', false);
		});

		test('gitlens.views.pull inline on a behind row hides only when diverged and landed', () => {
			const [regex] = getViewItemRegexes('gitlens.views.pull', 'gitlens:status', 'inline');
			assertShown(regex, 'gitlens:status:upstream:behind', true);
			assertShown(regex, 'gitlens:status-branch:upstream:behind', true);
			assertShown(regex, 'gitlens:status:upstream:behind+landed', true);
			assertShown(regex, 'gitlens:status-branch:upstream:behind+landed', true);
			assertShown(regex, 'gitlens:status:upstream:behind+ahead', true);
			assertShown(regex, 'gitlens:status:upstream:behind+ahead+landed', false);
			assertShown(regex, 'gitlens:status-branch:upstream:behind+ahead+landed', false);
		});

		test('gitlens.views.pull context menu shows on a behind row with any suffix', () => {
			const [regex] = getViewItemRegexes('gitlens.views.pull', 'gitlens:status', 'menu');
			assertShown(regex, 'gitlens:status:upstream:behind', true);
			assertShown(regex, 'gitlens:status:upstream:behind+landed', true);
			assertShown(regex, 'gitlens:status:upstream:behind+ahead+landed', true);
		});

		for (const placement of ['inline', 'menu'] as const) {
			test(`delete and switch show on a landed missing row (${placement})`, () => {
				const [branch] = getViewItemRegexes('gitlens.views.deleteLandedBranch', 'gitlens:status', placement);
				const [worktree] = getViewItemRegexes(
					'gitlens.views.deleteLandedWorktree',
					'gitlens:status',
					placement,
				);
				const [switchBranch] = getViewItemRegexes(
					'gitlens.switchToAnotherBranch:views',
					'gitlens:status',
					placement,
				);

				for (const base of [missing, branchMissing]) {
					assertShown(branch, `${base}+remotes+landed`, true);
					assertShown(branch, `${base}+remotes+landed+worktree`, false);
					assertShown(branch, `${base}+remotes`, false);
					assertShown(worktree, `${base}+remotes+landed+worktree`, true);
					assertShown(worktree, `${base}+remotes+landed`, false);
					assertShown(worktree, `${base}+remotes`, false);
					assertShown(switchBranch, `${base}+remotes+landed`, true);
					assertShown(switchBranch, `${base}+remotes+landed+worktree`, true);
					assertShown(switchBranch, `${base}+remotes`, false);
				}
				assertShown(branch, 'gitlens:status:upstream:same+landed', false);
			});
		}
	});

	suite('pull request node', () => {
		for (const placement of ['inline', 'menu'] as const) {
			test(`delete shows on a landed pull request node (${placement})`, () => {
				const branch = getViewItemRegex('gitlens.views.deleteLandedBranch', 'pullrequest', placement);
				const worktree = getViewItemRegex('gitlens.views.deleteLandedWorktree', 'pullrequest', placement);

				assertShown(branch, 'gitlens:pullrequest+refs+landed', true);
				assertShown(branch, 'gitlens:pullrequest+refs', false);
				assertShown(branch, 'gitlens:pullrequest+refs+landed+worktree', false);
				assertShown(branch, 'gitlens:pullrequest+refs+landed+current', false);

				assertShown(worktree, 'gitlens:pullrequest+refs+landed+worktree', true);
				assertShown(worktree, 'gitlens:pullrequest+refs+landed', false);
				assertShown(worktree, 'gitlens:pullrequest+refs+landed+worktree+current', false);
				assertShown(worktree, 'gitlens:pullrequest+refs+worktree', false);
			});
		}
	});
});
