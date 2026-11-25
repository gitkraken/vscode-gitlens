import * as assert from 'assert';
import { getHiddenRefExcludeArgs, getHiddenRefPatternGroups, normalizeHiddenRefPatterns } from '../hiddenRefs.utils.js';

suite('Hidden Refs Utils Test Suite', () => {
	suite('normalizeHiddenRefPatterns', () => {
		test('the defaults expand to the glob patterns', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/agents/*': true, 'refs/prefetch/*': true });
			assert.deepStrictEqual(result.patterns, ['refs/agents/*', 'refs/prefetch/*']);
			assert.deepStrictEqual(result.refused, []);
			assert.strictEqual(result.key, JSON.stringify(result.patterns));
		});

		test('a false entry is skipped without being refused', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/agents/*': false, 'refs/prefetch/*': true });
			assert.deepStrictEqual(result.patterns, ['refs/prefetch/*']);
			assert.deepStrictEqual(result.refused, []);
		});

		test('non-object input yields no patterns', () => {
			for (const raw of [undefined, null, 'refs/agents/*', 5, true, ['refs/agents/*']]) {
				const result = normalizeHiddenRefPatterns(raw);
				assert.deepStrictEqual(result.patterns, []);
				assert.strictEqual(result.key, '[]');
				assert.deepStrictEqual(result.refused, []);
			}
		});

		test('a non-boolean value is refused as invalid', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/agents/*': 'yes', 'refs/x/*': 1, 'refs/y/*': null });
			assert.deepStrictEqual(result.patterns, []);
			assert.deepStrictEqual(result.refused, [
				{ pattern: 'refs/agents/*', reason: 'invalid' },
				{ pattern: 'refs/x/*', reason: 'invalid' },
				{ pattern: 'refs/y/*', reason: 'invalid' },
			]);
		});

		test('trims, converts backslashes and strips trailing slashes', () => {
			const result = normalizeHiddenRefPatterns({ '  refs\\agents\\*/  ': true });
			assert.deepStrictEqual(result.patterns, ['refs/agents/*']);
		});

		test('an empty or whitespace-only key is skipped', () => {
			const result = normalizeHiddenRefPatterns({ '': true, '   ': true, '/': true });
			assert.deepStrictEqual(result.patterns, []);
			assert.deepStrictEqual(result.refused, []);
		});

		test('a negated key is refused', () => {
			const result = normalizeHiddenRefPatterns({ '!refs/agents/*': true });
			assert.deepStrictEqual(result.patterns, []);
			assert.deepStrictEqual(result.refused, [{ pattern: '!refs/agents/*', reason: 'negation' }]);
		});

		test('prefixes refs/ when missing', () => {
			const result = normalizeHiddenRefPatterns({ 'agents/*': true });
			assert.deepStrictEqual(result.patterns, ['refs/agents/*']);
		});

		test('refuses patterns covering core namespaces', () => {
			const cases = [
				'*',
				'refs/*',
				'refs/[h]eads/*',
				'refs/heads/*',
				'refs/heads/main',
				'refs/remotes/origin/*',
				'refs/tags/*',
				'refs/stash',
				'refs/stash/*',
				'refs/heads',
				'refs/*/foo',
				'refs/?gents/*',
				'heads/*',
			];
			for (const pattern of cases) {
				const result = normalizeHiddenRefPatterns({ [pattern]: true });
				assert.deepStrictEqual(result.patterns, [], pattern);
				assert.deepStrictEqual(result.refused, [{ pattern: pattern, reason: 'coreNamespace' }], pattern);
			}
		});

		test('accepts a namespace that merely starts with a core name', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/headsup/*': true });
			assert.deepStrictEqual(result.patterns, ['refs/headsup/*']);
		});

		test('a bare namespace expands to itself and everything under it', () => {
			assert.deepStrictEqual(normalizeHiddenRefPatterns({ 'refs/notes': true }).patterns, [
				'refs/notes',
				'refs/notes/*',
			]);
			assert.deepStrictEqual(normalizeHiddenRefPatterns({ agents: true }).patterns, [
				'refs/agents',
				'refs/agents/*',
			]);
		});

		test('a key without glob characters expands to itself and its children', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/agents/session': true });
			assert.deepStrictEqual(result.patterns, ['refs/agents/session', 'refs/agents/session/*']);
		});

		test('a key with a glob character is output as is', () => {
			const result = normalizeHiddenRefPatterns({
				'refs/agents/*': true,
				'refs/foo/a?c': true,
				'refs/foo/[ab]': true,
			});
			assert.deepStrictEqual(result.patterns, ['refs/agents/*', 'refs/foo/[ab]', 'refs/foo/a?c']);
		});

		test('mixes accepted and refused entries', () => {
			const result = normalizeHiddenRefPatterns({ 'refs/agents/*': true, 'refs/*': true, '!refs/x/*': true });
			assert.deepStrictEqual(result.patterns, ['refs/agents/*']);
			assert.deepStrictEqual(result.refused, [
				{ pattern: 'refs/*', reason: 'coreNamespace' },
				{ pattern: '!refs/x/*', reason: 'negation' },
			]);
		});

		test('output is sorted, deduped and the key is stable across insertion order', () => {
			const a = normalizeHiddenRefPatterns({ 'refs/b/*': true, 'refs/a/*': true, 'refs/a/*/': true });
			const b = normalizeHiddenRefPatterns({ 'refs/a/*': true, 'refs/b/*': true });
			assert.deepStrictEqual(a.patterns, ['refs/a/*', 'refs/b/*']);
			assert.deepStrictEqual(a.patterns, b.patterns);
			assert.strictEqual(a.key, b.key);
		});

		test('different pattern sets produce different keys', () => {
			const a = normalizeHiddenRefPatterns({ 'refs/a/*': true });
			const b = normalizeHiddenRefPatterns({ 'refs/a/*': true, 'refs/b/*': true });
			assert.notStrictEqual(a.key, b.key);
		});
	});

	suite('getHiddenRefExcludeArgs', () => {
		test('maps each pattern to an --exclude arg', () => {
			assert.deepStrictEqual(getHiddenRefExcludeArgs(['refs/a/*', 'refs/b/*']), [
				'--exclude=refs/a/*',
				'--exclude=refs/b/*',
			]);
		});

		test('returns an empty array for no patterns', () => {
			assert.deepStrictEqual(getHiddenRefExcludeArgs([]), []);
		});
	});

	suite('getHiddenRefPatternGroups', () => {
		test('an expanded literal entry drops with its nested glob, under its own name', () => {
			const { patterns } = normalizeHiddenRefPatterns({ 'refs/agents/*': true, 'refs/prefetch': true });
			assert.deepStrictEqual(
				[...getHiddenRefPatternGroups(patterns)],
				[
					['refs/agents/*', ['refs/agents/*']],
					['refs/prefetch', ['refs/prefetch', 'refs/prefetch/*']],
				],
			);
		});

		test('a glob entry ending in /* stays its own group', () => {
			assert.deepStrictEqual(
				[...getHiddenRefPatternGroups(['refs/x/a*', 'refs/x/a*/*'])],
				[
					['refs/x/a*', ['refs/x/a*']],
					['refs/x/a*/*', ['refs/x/a*/*']],
				],
			);
		});
	});
});
