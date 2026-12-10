import { l10n } from 'vscode';
import type { GitReference } from '@gitlens/git/models/reference.js';
import { createReference, getReferenceLabel, isBranchReference } from '@gitlens/git/utils/reference.utils.js';
import { getRevisionRangeParts, isRevisionRange } from '@gitlens/git/utils/revision.utils.js';
import type { Container } from '../container.js';
import { getBranchMergeTarget } from '../git/utils/-webview/branch.utils.js';
import { Directive } from './items/directive.js';
import type { ReferencesQuickPickIncludes } from './referencePicker.js';
import { showReferencePicker2 } from './referencePicker.js';
import { getRepositoryOrShowPicker } from './repositoryPicker.js';

export interface ComparisonPickerOptions {
	head?: GitReference;
	base?: GitReference;

	getTitleAndPlaceholder?: (
		step: 1 | 2,
		ref?: GitReference,
	) => { title: string | undefined; placeholder: string | undefined };

	headIncludes?: ReferencesQuickPickIncludes[];
	baseIncludes?: ReferencesQuickPickIncludes[];
}

/**
 * Shows a picker for selecting two references to compare
 *
 * @param repoPath Repository path, if not provided will prompt to select one
 * @param title The title of the quick pick
 * @param placeholder The placeholder text for the quick pick
 * @param options Options for the picker
 * @returns A promise resolving to the selected references or undefined if cancelled
 */
export async function showComparisonPicker(
	container: Container,
	repoPath: string | undefined,
	options?: ComparisonPickerOptions,
): Promise<{ repoPath: string; head: GitReference; base: GitReference } | undefined> {
	let { head, base } = options ?? {};

	let force = false;

	while (true) {
		let { title, placeholder } = {
			title: l10n.t('Compare'),
			placeholder: l10n.t('Choose a reference (branch, tag, etc) to compare'),
			...options?.getTitleAndPlaceholder?.(1),
		};

		repoPath ??= (await getRepositoryOrShowPicker(container, title))?.path;
		if (repoPath == null) return undefined;

		if (head == null || force) {
			const pick = await showReferencePicker2(repoPath, title, placeholder, {
				allowedAdditionalInput: { range: true, rev: true },
				include: options?.headIncludes ?? ['branches', 'tags', 'HEAD'],
				picked: head?.ref,
				preserveTypedRevisions: true,
				sort: { branches: { current: true } },
			});

			if (pick.value == null) return undefined;

			// Handle if a revision range was provided (e.g. ref1..ref2)
			if (isRevisionRange(pick.value.ref)) {
				const range = getRevisionRangeParts(pick.value.ref);
				if (range != null) {
					head = createReference(range.left || 'HEAD', repoPath, { refType: 'revision' });
					base = createReference(range.right || 'HEAD', repoPath, { refType: 'revision' });
					return { repoPath: repoPath, head: head, base: base };
				}
			}

			head = pick.value;
		}

		if (base == null || force) {
			({ title, placeholder } = {
				title: l10n.t('Compare {0} with', getReferenceLabel(head, { label: false, icon: false })),
				placeholder: l10n.t('Choose a reference (branch, tag, etc) to compare with'),
				...options?.getTitleAndPlaceholder?.(2, head),
			});

			if (isBranchReference(head)) {
				// get the merge target for the branch
				const branch = await container.git.getRepositoryService(repoPath).branches.getBranch(head.name);
				if (branch != null) {
					// A failed lookup leaves the base unselected rather than closing the picker
					const target = (
						await getBranchMergeTarget(container, branch, { keepSelfAtTip: true }).catch(() => undefined)
					)?.target;
					if (target != null) {
						base = createReference(target.ref, repoPath, { refType: 'revision' });
					}
				}
			}

			const pick = await showReferencePicker2(repoPath, title, placeholder, {
				allowBack: true,
				allowedAdditionalInput: { rev: true },
				exclude: [head.ref],
				include: options?.baseIncludes ?? ['branches', 'tags', 'HEAD'],
				picked: base?.ref,
				preserveTypedRevisions: true,
				sort: { branches: { current: true } },
			});

			if (pick.directive === Directive.Back) {
				force = true;
				continue;
			}
			if (pick.value == null) return undefined;

			base = pick.value;
		}

		break;
	}

	return { repoPath: repoPath, head: head, base: base };
}
