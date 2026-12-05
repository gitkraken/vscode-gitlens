import type { GitBranchStatus } from '@gitlens/git/models/branch.js';

export const repoFoldMinChars = 8;

export type ProviderMarkAction = 'openProvider' | 'openPopover';

export function middleEllipsis(text: string, keep: number): string {
	const chars = [...text];
	if (keep >= chars.length) return text;
	if (keep <= 0) return '';

	const tail = Math.floor(keep / 2);
	return `${chars.slice(0, keep - tail).join('')}…${tail > 0 ? chars.slice(-tail).join('') : ''}`;
}

export function fitMiddleEllipsis(text: string, fits: (candidate: string) => boolean): string {
	if (!text || fits(text)) return text;

	let low = 1;
	let high = [...text].length - 1;
	let best = '';
	while (low <= high) {
		const keep = Math.floor((low + high) / 2);
		const candidate = middleEllipsis(text, keep);
		if (fits(candidate)) {
			best = candidate;
			low = keep + 1;
		} else {
			high = keep - 1;
		}
	}
	return best;
}

export function tailEllipsis(text: string, keep: number): string {
	const chars = [...text];
	if (keep >= chars.length) return text;
	if (keep <= 0) return '';

	return `…${chars.slice(-keep).join('')}`;
}

export function fitTailEllipsis(text: string, fits: (candidate: string) => boolean): string {
	if (!text || fits(text)) return text;

	let low = 1;
	let high = [...text].length - 1;
	let best = '';
	while (low <= high) {
		const keep = Math.floor((low + high) / 2);
		const candidate = tailEllipsis(text, keep);
		if (fits(candidate)) {
			best = candidate;
			low = keep + 1;
		} else {
			high = keep - 1;
		}
	}
	return best;
}

export function fitBranchName(name: string, fits: (candidate: string) => boolean): string {
	return name.replace(/^\/+|\/+$/g, '').includes('/') ? fitTailEllipsis(name, fits) : fitMiddleEllipsis(name, fits);
}

export function getRepoFoldText(name: string): string {
	const chars = [...name];
	if (chars.length <= repoFoldMinChars) return name;

	return `${chars.slice(0, repoFoldMinChars).join('')}…`;
}

export function shouldFoldRepoName(name: string, fits: (candidate: string) => boolean): boolean {
	return !fits(getRepoFoldText(name));
}

export function getProviderMarkAction(
	provider: { url?: string; integration?: { connected: boolean } } | undefined,
	folded: boolean,
	needsSetup: boolean,
): ProviderMarkAction {
	if (folded || needsSetup || provider?.url == null || provider.integration?.connected === false) {
		return 'openPopover';
	}

	return 'openProvider';
}

export function isMenuKey(e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): boolean {
	if (e.altKey || e.ctrlKey || e.metaKey) return false;

	return e.key === 'ContextMenu' ? !e.shiftKey : e.key === 'F10' && e.shiftKey;
}

export function getBranchStatus(
	branch: { detached?: boolean; remote?: boolean; upstream?: { missing: boolean } } | undefined,
	tracking: { ahead: number; behind: number } | undefined,
): GitBranchStatus | undefined {
	if (branch == null) return undefined;
	if (branch.remote) return 'remote';
	if (branch.upstream == null) return branch.detached ? 'detached' : 'local';
	if (branch.upstream.missing) return 'missingUpstream';
	if (tracking == null) return undefined;
	if (tracking.ahead && tracking.behind) return 'diverged';
	if (tracking.ahead) return 'ahead';
	if (tracking.behind) return 'behind';

	return 'upToDate';
}

export function getChangesTotal(
	changes: { added: number; modified: number; deleted: number; renamed?: number } | undefined,
): number {
	if (changes == null) return 0;

	return changes.added + changes.modified + changes.deleted + (changes.renamed ?? 0);
}
