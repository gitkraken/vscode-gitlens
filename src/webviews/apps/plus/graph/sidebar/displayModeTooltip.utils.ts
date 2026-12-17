import * as l10n from '@vscode/l10n';
import { formatPlural } from '@gitlens/utils/plural.js';

export type HealthToggleCounts = { suggested: number; safe: number; review: number };
export type HealthToggleStatKind = 'suggested' | 'safe' | 'review';
export type HealthToggleStat = { kind: HealthToggleStatKind; text: string };

export function getHealthToggleStats(counts: HealthToggleCounts): HealthToggleStat[] {
	const stats: HealthToggleStat[] = [];

	if (counts.suggested > 0) {
		stats.push({
			kind: 'suggested',
			text: formatPlural(
				l10n.t('{0, plural, one{{0} optimization suggested} other{{0} optimizations suggested}}'),
				[counts.suggested],
			),
		});
	}
	if (counts.safe > 0) {
		stats.push({
			kind: 'safe',
			text: formatPlural(
				l10n.t(
					'{count, plural, one{{count} branch or worktree safe to delete} other{{count} branches or worktrees safe to delete}}',
				),
				{ count: counts.safe },
			),
		});
	}
	if (counts.review > 0) {
		stats.push({
			kind: 'review',
			text: formatPlural(
				l10n.t(
					'{count, plural, one{{count} branch or worktree needs review} other{{count} branches or worktrees need review}}',
				),
				{ count: counts.review },
			),
		});
	}

	return stats;
}

export function getHealthToggleAriaLabel(label: string, stats: readonly HealthToggleStat[]): string {
	if (!stats.length) return label;

	const joined = stats.map(s => s.text).reduce((all, text) => l10n.t('{0}, {1}', all, text));
	return l10n.t('{0} — {1}', label, joined);
}
