import type {
	HiddenRefPatternScope,
	HiddenRefPatternValues,
	HiddenRefRefusalReason,
} from '@gitlens/git/utils/hiddenRefs.utils.js';
import {
	getHiddenRefPatternGroups,
	getHiddenRefPatternSource,
	normalizeHiddenRefPatterns,
} from '@gitlens/git/utils/hiddenRefs.utils.js';

export interface HiddenRefRow {
	readonly pattern: string;
	readonly builtIn: boolean;
	readonly enabled: boolean;
	readonly invalid: boolean;
	readonly refused?: HiddenRefRefusalReason;
	readonly source?: { readonly scope: HiddenRefPatternScope; readonly overridesGlobal: boolean };
	readonly covers?: string;
}

export type HiddenRefInputValidation =
	| { readonly status: 'empty' }
	| { readonly status: 'refused'; readonly reason: HiddenRefRefusalReason }
	| { readonly status: 'duplicate'; readonly key: string; readonly existing: string }
	| { readonly status: 'valid'; readonly key: string };

function getEffectiveHiddenRefPatterns(values: HiddenRefPatternValues): Readonly<Record<string, unknown>> {
	return { ...values.defaultValue, ...values.globalValue, ...values.workspaceValue };
}

export function getHiddenRefRows(values: HiddenRefPatternValues): HiddenRefRow[] {
	const defaults = values.defaultValue ?? {};
	const effective = getEffectiveHiddenRefPatterns(values);

	const toRow = (pattern: string, builtIn: boolean): HiddenRefRow => {
		const value = effective[pattern];
		const normalized = normalizeHiddenRefPatterns({ [pattern]: true });
		return {
			pattern: pattern,
			builtIn: builtIn,
			enabled: value === true,
			invalid: typeof value !== 'boolean',
			refused: normalized.refused[0]?.reason,
			source: getHiddenRefPatternSource(values, pattern),
			covers: normalized.patterns.length > 1 ? normalized.patterns[0] : undefined,
		};
	};

	return [
		...Object.keys(defaults).map(p => toRow(p, true)),
		...Object.keys(effective)
			.filter(p => !Object.hasOwn(defaults, p))
			.map(p => toRow(p, false)),
	];
}

export function getHiddenRefCounts(rows: readonly HiddenRefRow[]): { on: number; total: number } {
	return { on: rows.filter(r => r.enabled && r.refused == null).length, total: rows.length };
}

export function validateHiddenRefInput(input: string, values: HiddenRefPatternValues): HiddenRefInputValidation {
	const candidate = normalizeHiddenRefPatterns({ [input]: true });
	if (candidate.refused.length) return { status: 'refused', reason: candidate.refused[0].reason };
	if (!candidate.patterns.length) return { status: 'empty' };

	const key = candidate.patterns[0];
	for (const existing of Object.keys(getEffectiveHiddenRefPatterns(values))) {
		const patterns = normalizeHiddenRefPatterns({ [existing]: true }).patterns;
		if (!patterns.length) continue;

		const groups = getHiddenRefPatternGroups([...new Set([...patterns, ...candidate.patterns])]);
		for (const members of groups.values()) {
			if (members.some(m => candidate.patterns.includes(m)) && members.some(m => patterns.includes(m))) {
				return { status: 'duplicate', key: key, existing: existing };
			}
		}
	}

	return { status: 'valid', key: key };
}
