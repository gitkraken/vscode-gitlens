import type { Disposable, TextEditor, Uri } from 'vscode';
import { l10n, window } from 'vscode';
import { filterMap } from '@gitlens/utils/array.js';
import { map } from '@gitlens/utils/iterable.js';
import { GlyphChars } from '../constants.js';
import type { Container } from '../container.js';
import type { GlRepository } from '../git/models/repository.js';
import { groupRepositories } from '../git/utils/-webview/repository.utils.js';
import { sortRepositories, sortRepositoriesGrouped } from '../git/utils/-webview/sorting.js';
import { getQuickPickIgnoreFocusOut } from '../system/-webview/vscode.js';
import type { QuickPickResult } from './items/common.js';
import { createQuickPickSeparator } from './items/common.js';
import type { DirectiveQuickPickItem } from './items/directive.js';
import { isDirectiveQuickPickItem } from './items/directive.js';
import type { RepositoryQuickPickItem } from './items/gitWizard.js';
import { createRepositoryQuickPickItem } from './items/gitWizard.js';

export async function getBestRepositoryOrShowPicker(
	container: Container,
	uri: Uri | undefined,
	editor: TextEditor | undefined,
	title: string,
	placeholder?: string,
	options?: { excludeWorktrees?: boolean; filter?: (r: GlRepository) => Promise<boolean> },
): Promise<GlRepository | undefined> {
	return getRepositoryOrShowPickerCore(
		container,
		container.git.getBestRepository(uri, editor),
		title,
		placeholder,
		options,
	);
}

export async function getRepositoryOrShowPicker(
	container: Container,
	title: string,
	placeholder?: string,
	pathOrUri?: string | Uri,
	options?: { excludeWorktrees?: boolean; filter?: (r: GlRepository) => Promise<boolean> },
): Promise<GlRepository | undefined> {
	return getRepositoryOrShowPickerCore(
		container,
		pathOrUri == null
			? container.git.highlander
			: await container.git.getOrAddRepository(pathOrUri, { opened: false }),
		title,
		placeholder,
		options,
	);
}

async function getRepositoryOrShowPickerCore(
	container: Container,
	repository: GlRepository | undefined,
	title: string,
	placeholder?: string,
	options?: { excludeWorktrees?: boolean; filter?: (r: GlRepository) => Promise<boolean> },
): Promise<GlRepository | undefined> {
	if (repository != null && options?.filter != null) {
		if (!(await options.filter(repository))) {
			repository = undefined;
		}
	}
	if (repository != null) return repository;

	const result = await showRepositoryPicker2(container, title, placeholder, undefined, {
		autoPick: true,
		...options,
	});
	return result?.value;
}

export async function showRepositoryPicker(
	container: Container,
	title: string | undefined,
	placeholder?: string,
	repositories?: readonly GlRepository[],
	options?: {
		excludeWorktrees?: boolean;
		filter?: (r: GlRepository) => Promise<boolean>;
		getDetail?: (repository: GlRepository, signal: AbortSignal) => Promise<string | undefined>;
		ignoreFocusOut?: boolean;
		picked?: GlRepository;
	},
): Promise<GlRepository | undefined> {
	const result = await showRepositoryPicker2(container, title, placeholder, repositories, options);
	return result?.value;
}

export async function showRepositoryPicker2(
	container: Container,
	title: string | undefined,
	placeholder?: string,
	repositories?: readonly GlRepository[],
	options?: {
		additionalItem?: DirectiveQuickPickItem;
		autoPick?: boolean;
		excludeWorktrees?: boolean;
		filter?: (r: GlRepository) => Promise<boolean>;
		getDetail?: (repository: GlRepository, signal: AbortSignal) => Promise<string | undefined>;
		ignoreFocusOut?: boolean;
		picked?: GlRepository;
	},
): Promise<QuickPickResult<GlRepository>> {
	let repos: Iterable<GlRepository> = (repositories ??= container.git.openRepositories);

	if (options?.filter != null) {
		const { filter } = options;
		repos = filterMap(
			await Promise.allSettled(map(repositories, async r => ((await filter(r)) ? r : undefined))),
			r => (r.status === 'fulfilled' ? r.value : undefined),
		);
	}

	const grouped = groupRepositories(repos);
	if (options?.excludeWorktrees) {
		repos = sortRepositories([...grouped.keys()]);
	} else {
		repos = sortRepositoriesGrouped(grouped);
	}

	const items = await Promise.all<Promise<DirectiveQuickPickItem | RepositoryQuickPickItem>>(
		map(repos, r =>
			createRepositoryQuickPickItem(r, r === options?.picked, {
				branch: true,
				indent: !grouped.has(r),
				status: true,
			}),
		),
	);
	if (!items.length) return { value: undefined };

	if (options?.additionalItem != null) {
		items.unshift(options.additionalItem, createQuickPickSeparator());
	} else if (options?.autoPick && items.length === 1) {
		return { value: (items[0] as RepositoryQuickPickItem).item };
	}

	const quickpick = window.createQuickPick<DirectiveQuickPickItem | RepositoryQuickPickItem>();
	quickpick.ignoreFocusOut = options?.ignoreFocusOut ?? getQuickPickIgnoreFocusOut();

	const disposables: Disposable[] = [];
	const abortController = new AbortController();

	try {
		const pick = await new Promise<QuickPickResult<GlRepository>>(resolve => {
			disposables.push(
				quickpick.onDidHide(() => {
					abortController.abort();
					resolve({ value: undefined });
				}),
				quickpick.onDidAccept(() => {
					if (!quickpick.activeItems.length) return;

					const [item] = quickpick.activeItems;
					if (isDirectiveQuickPickItem(item)) {
						resolve({ directive: item.directive });
					} else {
						resolve({ value: item?.item });
					}
				}),
			);

			quickpick.title = title;
			quickpick.placeholder = placeholder;
			quickpick.matchOnDescription = true;
			quickpick.matchOnDetail = true;
			quickpick.items = items;
			quickpick.activeItems = items.filter(i => i.picked);

			quickpick.show();

			const { getDetail } = options ?? {};
			if (getDetail != null) {
				const repoItems = items.filter((i): i is RepositoryQuickPickItem => !isDirectiveQuickPickItem(i));
				quickpick.busy = repoItems.length > 0;

				void Promise.allSettled(
					repoItems.map(async item => {
						const detail = await getDetail(item.item, abortController.signal);
						if (abortController.signal.aborted || !detail) return;

						item.detail = detail;
						const active = quickpick.activeItems;
						quickpick.items = [...quickpick.items];
						quickpick.activeItems = active;
					}),
				).then(() => {
					if (abortController.signal.aborted) return;

					quickpick.busy = false;
				});
			}
		});

		return pick;
	} finally {
		abortController.abort();
		quickpick.dispose();
		disposables.forEach(d => void d.dispose());
	}
}

export async function showRepositoriesPicker(
	container: Container,
	title: string | undefined,
	placeholder?: string,
	repositories?: GlRepository[],
	options?: {
		excludeWorktrees?: boolean;
		filter?: (r: GlRepository) => Promise<boolean>;
		picked?: readonly GlRepository[];
	},
): Promise<readonly GlRepository[]> {
	const result = await showRepositoriesPicker2(container, title, placeholder, repositories, options);
	return result?.value ?? [];
}

export async function showRepositoriesPicker2(
	container: Container,
	title: string | undefined,
	placeholder?: string,
	repositories?: readonly GlRepository[],
	options?: {
		additionalItems?: DirectiveQuickPickItem[];
		excludeWorktrees?: boolean;
		filter?: (r: GlRepository) => Promise<boolean>;
		picked?: readonly GlRepository[];
	},
): Promise<QuickPickResult<GlRepository[]>> {
	let repos: Iterable<GlRepository> = (repositories ??= container.git.openRepositories);

	if (options?.filter != null) {
		const { filter } = options;
		repos = filterMap(
			await Promise.allSettled(map(repositories, async r => ((await filter(r)) ? r : undefined))),
			r => (r.status === 'fulfilled' ? r.value : undefined),
		);
	}

	const grouped = groupRepositories(repos);
	if (options?.excludeWorktrees) {
		repos = sortRepositories([...grouped.keys()]);
	} else {
		repos = sortRepositoriesGrouped(grouped);
	}

	const items = await Promise.all<Promise<RepositoryQuickPickItem | DirectiveQuickPickItem>>(
		map(repos, r =>
			createRepositoryQuickPickItem(r, options?.picked?.includes(r), {
				branch: true,
				status: true,
			}),
		),
	);
	if (!items.length) return { value: undefined };

	if (options?.additionalItems?.length) {
		items.unshift(...options.additionalItems, createQuickPickSeparator());
	}

	const quickpick = window.createQuickPick<RepositoryQuickPickItem | DirectiveQuickPickItem>();
	quickpick.ignoreFocusOut = getQuickPickIgnoreFocusOut();

	const disposables: Disposable[] = [];

	let selected: readonly (RepositoryQuickPickItem | DirectiveQuickPickItem)[] = [];

	try {
		const pick = await new Promise<QuickPickResult<GlRepository[]>>(resolve => {
			disposables.push(
				quickpick.onDidHide(() => resolve({ value: undefined })),
				quickpick.onDidChangeSelection(e => {
					const directives = e.filter(isDirectiveQuickPickItem);
					const prevDirectives = new Set(selected.filter(isDirectiveQuickPickItem));

					if (directives.length > 1) {
						// Multiple directives selected - keep only the newly added one, unless there are also non-directive items selected
						if (e.some(i => !isDirectiveQuickPickItem(i))) {
							selected = e.filter(i => !isDirectiveQuickPickItem(i));
						} else {
							const newDirective = directives.find(d => !prevDirectives.has(d));
							selected = newDirective != null ? [newDirective] : [directives[0]];
						}
					} else if (directives.length > prevDirectives.size) {
						// A directive was selected, clear other selections
						selected = directives;
					} else if (directives.length && e.length > directives.length) {
						// A directive was already selected and user selected something else, clear directives
						selected = e.filter(i => !isDirectiveQuickPickItem(i));
					} else {
						selected = e;
					}

					if (selected !== e) {
						quickpick.selectedItems = selected;
					}
				}),
				quickpick.onDidAccept(() => {
					const selected = quickpick.selectedItems;
					if (selected.length === 1 && isDirectiveQuickPickItem(selected[0])) {
						resolve({ directive: selected[0].directive });
					} else {
						resolve({
							value: selected
								.filter((i): i is RepositoryQuickPickItem => !isDirectiveQuickPickItem(i))
								.map(i => i.item),
						});
					}
				}),
			);

			quickpick.title = title;
			quickpick.placeholder = placeholder;
			quickpick.matchOnDescription = true;
			quickpick.matchOnDetail = true;
			quickpick.items = items;
			quickpick.canSelectMany = true;

			const picked = items.filter(i => i.picked);
			// Select all the repositories by default
			selected = picked.length ? picked : items;
			quickpick.selectedItems = selected;

			quickpick.show();
		});

		return pick;
	} finally {
		quickpick.dispose();
		disposables.forEach(d => void d.dispose());
	}
}

export function getRepositoryPickerTitleAndPlaceholder(
	repositories: GlRepository[],
	_action: 'Switch',
	context?: string,
): { title: string; placeholder: string } {
	const hasWorktrees = repositories.some(r => r.isWorktree);
	const title = !context
		? l10n.t('Switch')
		: hasWorktrees
			? l10n.t('Switch Repository or Worktree {0} {1}', GlyphChars.Dot, context)
			: l10n.t('Switch Repository {0} {1}', GlyphChars.Dot, context);
	const placeholder = hasWorktrees
		? l10n.t('Select a repository or worktree to switch to')
		: l10n.t('Select a repository to switch to');

	return { title: title, placeholder: placeholder };
}
