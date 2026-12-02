import * as assert from 'assert';
import { getHiddenRefCounts, getHiddenRefRows, validateHiddenRefInput } from '../settings-hidden-refs.utils.js';

const defaults = { 'refs/agents/*': true, 'refs/prefetch/*': true };

suite('settings — Hidden Refs editor', () => {
	suite('getHiddenRefRows', () => {
		test('lists the built-ins first, then the custom patterns', () => {
			const rows = getHiddenRefRows({
				defaultValue: defaults,
				globalValue: { 'refs/jj': true },
				workspaceValue: { 'refs/kepler/*': false },
			});
			assert.deepStrictEqual(
				rows.map(r => [r.pattern, r.builtIn, r.enabled]),
				[
					['refs/agents/*', true, true],
					['refs/prefetch/*', true, true],
					['refs/jj', false, true],
					['refs/kepler/*', false, false],
				],
			);
		});

		test('a built-in turned off in the settings stays a built-in row, unchecked', () => {
			const [agents] = getHiddenRefRows({ defaultValue: defaults, globalValue: { 'refs/agents/*': false } });
			assert.strictEqual(agents.builtIn, true);
			assert.strictEqual(agents.enabled, false);
			assert.deepStrictEqual(agents.source, { scope: 'global', overridesGlobal: false });
		});

		test('a built-in without an override has no source', () => {
			assert.strictEqual(getHiddenRefRows({ defaultValue: defaults })[0].source, undefined);
		});

		test('a custom pattern reports the scope that supplies its effective value', () => {
			const rows = getHiddenRefRows({
				defaultValue: defaults,
				globalValue: { 'refs/jj': true, 'refs/user': true },
				workspaceValue: { 'refs/jj': false },
			});
			assert.deepStrictEqual(rows.find(r => r.pattern === 'refs/jj')?.source, {
				scope: 'workspace',
				overridesGlobal: true,
			});
			assert.deepStrictEqual(rows.find(r => r.pattern === 'refs/user')?.source, {
				scope: 'global',
				overridesGlobal: false,
			});
		});

		test('a pattern without a glob reports the namespace it also covers', () => {
			const rows = getHiddenRefRows({ defaultValue: defaults, globalValue: { jj: true, 'refs/x/*': true } });
			assert.strictEqual(rows.find(r => r.pattern === 'jj')?.covers, 'refs/jj');
			assert.strictEqual(rows.find(r => r.pattern === 'refs/x/*')?.covers, undefined);
		});

		test('a hand-edited non-boolean value shows as an invalid, unchecked row', () => {
			const row = getHiddenRefRows({
				defaultValue: defaults,
				globalValue: { 'refs/jj': 'yes' as unknown as boolean },
			}).find(r => r.pattern === 'refs/jj');
			assert.strictEqual(row?.invalid, true);
			assert.strictEqual(row?.enabled, false);
		});

		test('a hand-edited refused pattern carries its refusal reason', () => {
			const rows = getHiddenRefRows({
				defaultValue: defaults,
				globalValue: { 'refs/heads/*': true, '!refs/x/*': true },
			});
			assert.strictEqual(rows.find(r => r.pattern === 'refs/heads/*')?.refused, 'coreNamespace');
			assert.strictEqual(rows.find(r => r.pattern === '!refs/x/*')?.refused, 'negation');
		});

		test('with no settings at all there are no rows', () => {
			assert.deepStrictEqual(getHiddenRefRows({}), []);
		});
	});

	suite('getHiddenRefCounts', () => {
		test('counts the enabled patterns out of all patterns', () => {
			const rows = getHiddenRefRows({
				defaultValue: defaults,
				globalValue: { 'refs/agents/*': false, 'refs/jj': true, 'refs/heads/*': true },
			});
			assert.deepStrictEqual(getHiddenRefCounts(rows), { on: 2, total: 4 });
		});
	});

	suite('validateHiddenRefInput', () => {
		test('an empty or blank input is empty', () => {
			for (const input of ['', '   ', '/']) {
				assert.deepStrictEqual(validateHiddenRefInput(input, { defaultValue: defaults }), { status: 'empty' });
			}
		});

		test('saves the normalized key, not the expanded pair', () => {
			assert.deepStrictEqual(validateHiddenRefInput('  jj\\ops/ ', { defaultValue: defaults }), {
				status: 'valid',
				key: 'refs/jj/ops',
			});
			assert.deepStrictEqual(validateHiddenRefInput('refs/kepler/*', { defaultValue: defaults }), {
				status: 'valid',
				key: 'refs/kepler/*',
			});
		});

		test('refuses the core namespaces', () => {
			for (const input of ['refs/heads/*', 'tags', 'refs/remotes/origin', 'refs/stash', 'refs/*']) {
				assert.deepStrictEqual(validateHiddenRefInput(input, { defaultValue: defaults }), {
					status: 'refused',
					reason: 'coreNamespace',
				});
			}
		});

		test('refuses a negation', () => {
			assert.deepStrictEqual(validateHiddenRefInput('!refs/agents/*', { defaultValue: defaults }), {
				status: 'refused',
				reason: 'negation',
			});
		});

		test('an exact or normalized match is a duplicate', () => {
			assert.deepStrictEqual(validateHiddenRefInput('agents/*', { defaultValue: defaults }), {
				status: 'duplicate',
				key: 'refs/agents/*',
				existing: 'refs/agents/*',
			});
		});

		test('a bare namespace duplicates its glob, and the glob its bare namespace', () => {
			assert.deepStrictEqual(validateHiddenRefInput('refs/agents', { defaultValue: defaults }), {
				status: 'duplicate',
				key: 'refs/agents',
				existing: 'refs/agents/*',
			});
			assert.deepStrictEqual(
				validateHiddenRefInput('refs/jj/*', { defaultValue: defaults, globalValue: { jj: true } }),
				{ status: 'duplicate', key: 'refs/jj/*', existing: 'jj' },
			);
		});

		test('a disabled pattern still counts as a duplicate', () => {
			assert.deepStrictEqual(
				validateHiddenRefInput('refs/agents/*', {
					defaultValue: defaults,
					workspaceValue: { 'refs/agents/*': false },
				}),
				{ status: 'duplicate', key: 'refs/agents/*', existing: 'refs/agents/*' },
			);
		});

		test('a nested namespace is not a duplicate of its parent glob', () => {
			assert.deepStrictEqual(validateHiddenRefInput('refs/agents/session', { defaultValue: defaults }), {
				status: 'valid',
				key: 'refs/agents/session',
			});
		});
	});
});
