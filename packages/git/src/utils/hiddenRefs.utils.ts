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

	const keys = getEnabledKeysForMembers(effective, members);
	if (!keys.length) return undefined;

	const target = keys.some(k => workspace[k] === true) ? 'workspace' : 'global';
	const value: Record<string, boolean> = { ...(target === 'workspace' ? workspace : global) };
	for (const k of keys) {
		value[k] = false;
	}
	return { target: target, keys: keys, value: value };
}

function getEnabledKeysForMembers(effective: Readonly<Record<string, unknown>>, members: readonly string[]): string[] {
	return Object.keys(effective).filter(
		k => effective[k] === true && normalizeHiddenRefPatterns({ [k]: true }).patterns.some(p => members.includes(p)),
	);
}

export type HiddenRefPatternScope = 'global' | 'workspace';

export interface HiddenRefPatternEdit {
	readonly pattern: string;
	readonly value: boolean | undefined;
}

export interface HiddenRefPatternWrite {
	readonly target: HiddenRefPatternScope;
	readonly value: Record<string, boolean> | undefined;
}

export function getHiddenRefPatternSource(
	values: HiddenRefPatternValues,
	pattern: string,
): { readonly scope: HiddenRefPatternScope; readonly overridesGlobal: boolean } | undefined {
	const inGlobal = values.globalValue != null && Object.hasOwn(values.globalValue, pattern);
	if (values.workspaceValue != null && Object.hasOwn(values.workspaceValue, pattern)) {
		return { scope: 'workspace', overridesGlobal: inGlobal };
	}
	return inGlobal ? { scope: 'global', overridesGlobal: false } : undefined;
}

export function getHiddenRefPatternTarget(
	values: HiddenRefPatternValues,
	pattern: string,
	scope: HiddenRefPatternScope,
): HiddenRefPatternScope {
	return scope === 'workspace' || getHiddenRefPatternSource(values, pattern)?.scope === 'workspace'
		? 'workspace'
		: 'global';
}

export function getHiddenRefPatternWrites(
	values: HiddenRefPatternValues,
	edits: readonly HiddenRefPatternEdit[],
	scope: HiddenRefPatternScope,
): HiddenRefPatternWrite[] {
	const defaults: Readonly<Record<string, boolean>> = values.defaultValue ?? {};
	const layers: Record<HiddenRefPatternScope, Record<string, boolean>> = {
		global: { ...values.globalValue },
		workspace: { ...values.workspaceValue },
	};
	const changed = new Set<HiddenRefPatternScope>();

	const remove = (target: HiddenRefPatternScope, key: string) => {
		if (!Object.hasOwn(layers[target], key)) return;

		layers[target] = Object.fromEntries(Object.entries(layers[target]).filter(([k]) => k !== key));
		changed.add(target);
	};

	for (const edit of edits) {
		if (edit.value === undefined) {
			remove('global', edit.pattern);
			remove('workspace', edit.pattern);
			continue;
		}

		let keys = [edit.pattern];
		if (!edit.value && Object.hasOwn(defaults, edit.pattern)) {
			const effective = { ...defaults, ...layers.global, ...layers.workspace };
			const own = normalizeHiddenRefPatterns({ [edit.pattern]: true }).patterns;
			const groups = getHiddenRefPatternGroups(
				normalizeHiddenRefPatterns({ ...effective, [edit.pattern]: true }).patterns,
			);
			const members = [...groups.values()].filter(m => m.some(p => own.includes(p))).flat();
			keys = [...new Set([edit.pattern, ...getEnabledKeysForMembers(effective, members)])];
		}

		for (const key of keys) {
			const target = getHiddenRefPatternTarget(
				{ globalValue: layers.global, workspaceValue: layers.workspace },
				key,
				scope,
			);
			const below =
				target === 'workspace' && Object.hasOwn(layers.global, key) ? layers.global[key] : defaults[key];

			if (below === edit.value) {
				remove(target, key);
			} else if (layers[target][key] !== edit.value) {
				layers[target][key] = edit.value;
				changed.add(target);
			}
		}
	}

	return (['global', 'workspace'] as const)
		.filter(target => changed.has(target))
		.map(target => ({
			target: target,
			value: Object.keys(layers[target]).length ? layers[target] : undefined,
		}));
}
