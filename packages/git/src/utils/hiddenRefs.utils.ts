export type HiddenRefRefusalReason = 'coreNamespace' | 'negation' | 'invalid';

export interface NormalizedHiddenRefPatterns {
	readonly patterns: string[];
	readonly key: string;
	readonly refused: { pattern: string; reason: HiddenRefRefusalReason }[];
}

const coreNamespaces = new Set(['heads', 'remotes', 'tags', 'stash']);
const namespacePattern = /^refs\/([^/*?[\]\\]+)(?:\/.+)?$/;
const globPattern = /[*?[]/;

export function normalizeHiddenRefPatterns(raw: unknown): NormalizedHiddenRefPatterns {
	const output = new Set<string>();
	const refused: { pattern: string; reason: HiddenRefRefusalReason }[] = [];

	if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) {
		for (const [pattern, enabled] of Object.entries(raw)) {
			if (typeof enabled !== 'boolean') {
				refused.push({ pattern: pattern, reason: 'invalid' });
				continue;
			}
			if (!enabled) continue;

			let key = pattern.trim().replace(/\\/g, '/').replace(/\/+$/, '');
			if (!key) continue;

			if (key.startsWith('!')) {
				refused.push({ pattern: pattern, reason: 'negation' });
				continue;
			}

			if (!key.startsWith('refs/')) {
				key = `refs/${key}`;
			}

			const match = namespacePattern.exec(key);
			if (match == null || coreNamespaces.has(match[1])) {
				refused.push({ pattern: pattern, reason: 'coreNamespace' });
				continue;
			}

			output.add(key);
			if (!globPattern.test(key)) {
				output.add(`${key}/*`);
			}
		}
	}

	const patterns = [...output].sort();
	return { patterns: patterns, key: JSON.stringify(patterns), refused: refused };
}

export function getHiddenRefExcludeArgs(patterns: readonly string[]): string[] {
	return patterns.map(p => `--exclude=${p}`);
}

export function getHiddenRefPatternGroups(patterns: readonly string[]): Map<string, string[]> {
	const groups = new Map<string, string[]>();
	for (const pattern of patterns) {
		if (pattern.endsWith('/*')) {
			const base = pattern.slice(0, -2);
			if (!globPattern.test(base) && patterns.includes(base)) continue;
		}

		const nested = `${pattern}/*`;
		groups.set(pattern, !globPattern.test(pattern) && patterns.includes(nested) ? [pattern, nested] : [pattern]);
	}
	return groups;
}

export interface HiddenRefPatternValues {
	readonly defaultValue?: Readonly<Record<string, boolean>>;
	readonly globalValue?: Readonly<Record<string, boolean>>;
	readonly workspaceValue?: Readonly<Record<string, boolean>>;
}

export interface HiddenRefPatternDisable {
	readonly target: 'global' | 'workspace';
	readonly keys: string[];
	readonly value: Record<string, boolean>;
}

export function getHiddenRefPatternDisable(
	values: HiddenRefPatternValues,
	pattern: string,
): HiddenRefPatternDisable | undefined {
	const global = values.globalValue ?? {};
	const workspace = values.workspaceValue ?? {};
	const effective: Record<string, boolean> = { ...values.defaultValue, ...global, ...workspace };

	const members = getHiddenRefPatternGroups(normalizeHiddenRefPatterns(effective).patterns).get(pattern);
	if (members == null) return undefined;

	const keys = Object.keys(effective).filter(
		k => effective[k] === true && normalizeHiddenRefPatterns({ [k]: true }).patterns.some(p => members.includes(p)),
	);
	if (!keys.length) return undefined;

	const target = keys.some(k => workspace[k] === true) ? 'workspace' : 'global';
	const value: Record<string, boolean> = { ...(target === 'workspace' ? workspace : global) };
	for (const k of keys) {
		value[k] = false;
	}
	return { target: target, keys: keys, value: value };
}
