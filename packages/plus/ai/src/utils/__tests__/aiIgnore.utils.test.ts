import * as assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AIIgnoreReadError } from '../../errors.js';
import type { AIIgnore } from '../aiIgnore.utils.js';
import { aiIgnoreFileNames, defaultAIIgnorePatterns, loadAIIgnore } from '../aiIgnore.utils.js';

const repoPath = '/home/me/repo';

function codedError(code: string | undefined): Error {
	return Object.assign(new Error(code ?? 'no code'), code != null ? { code: code } : {});
}

function fakeReader(
	files: Record<string, string | Error>,
	absent: string = 'ENOENT',
): { readFile: (fileName: string) => Promise<string>; reads: string[] } {
	const reads: string[] = [];
	return {
		reads: reads,
		readFile: (fileName: string) => {
			reads.push(fileName);

			const content = files[fileName];
			if (content == null) return Promise.reject(codedError(absent));
			if (typeof content !== 'string') return Promise.reject(content);

			return Promise.resolve(content);
		},
	};
}

function load(files: Record<string, string | Error> = {}, patterns?: readonly string[]): Promise<AIIgnore> {
	return loadAIIgnore({ repoPath: repoPath, readFile: fakeReader(files).readFile, patterns: patterns });
}

suite('aiIgnore Test Suite', () => {
	suite('defaults', () => {
		test('match the default of the gitlens.ai.exclude.files setting', () => {
			const manifest = JSON.parse(
				readFileSync(new URL('../../../../../../package.json', import.meta.url), 'utf8'),
			) as {
				contributes: {
					configuration: { properties?: Record<string, { default?: Record<string, boolean> }> }[];
				};
			};
			const setting = manifest.contributes.configuration
				.map(c => c.properties?.['gitlens.ai.exclude.files'])
				.find(p => p != null);

			assert.deepStrictEqual(Object.keys(setting?.default ?? {}), defaultAIIgnorePatterns);
			assert.ok(Object.values(setting?.default ?? {}).every(enabled => enabled));
		});

		const cases: [title: string, ignored: string[], allowed?: string[]][] = [
			['excludes pnpm-lock.yaml', ['pnpm-lock.yaml', 'some/nested/pnpm-lock.yaml']],
			['excludes package-lock.json', ['package-lock.json', 'packages/app/package-lock.json']],
			['excludes yarn.lock', ['yarn.lock', 'frontend/yarn.lock']],
			['excludes Cargo.lock', ['Cargo.lock', 'rust/project/Cargo.lock']],
			['excludes Gemfile.lock', ['Gemfile.lock', 'ruby/app/Gemfile.lock']],
			['excludes composer.lock', ['composer.lock', 'php/project/composer.lock']],
			['excludes Pipfile.lock', ['Pipfile.lock', 'python/app/Pipfile.lock']],
			['excludes poetry.lock', ['poetry.lock', 'python/project/poetry.lock']],
			['excludes go.sum', ['go.sum', 'services/api/go.sum']],
			['excludes .min.js files', ['app.min.js', 'dist/bundle.min.js', 'vendor/jquery.min.js'], ['src/app.js']],
			['excludes .min.css files', ['styles.min.css', 'assets/theme.min.css'], ['styles/main.css']],
			['excludes .map files', ['app.js.map', 'dist/bundle.js.map', 'styles.css.map']],
			['excludes dist/ files', ['dist/index.js', 'dist/nested/file.ts', 'packages/lib/dist/output.js']],
			['excludes out/ files', ['out/extension.js', 'out/test/file.js']],
			['excludes build/ files', ['build/app.js', 'packages/core/build/index.js']],
			[
				'excludes node_modules/ files',
				['node_modules/lodash/index.js', 'packages/app/node_modules/react/index.js'],
			],
			['allows source files', [], ['src/main.ts', 'src/utils/helper.ts', 'src/app.js', 'lib/utils.js']],
			['allows config files', [], ['package.json', 'tsconfig.json', '.eslintrc.json']],
			['allows README', [], ['README.md']],
		];

		for (const [title, ignored, allowed] of cases) {
			test(title, async () => {
				const aiIgnore = await load();
				for (const path of ignored) {
					assert.strictEqual(aiIgnore.isIgnored(path), true, path);
				}
				for (const path of allowed ?? []) {
					assert.strictEqual(aiIgnore.isIgnored(path), false, path);
				}
			});
		}
	});

	suite('loading', () => {
		test('tries the files in priority order and reads no further than the first found', async () => {
			assert.deepStrictEqual([...aiIgnoreFileNames], ['.aiignore', '.cursorignore', '.aiexclude']);

			const reader = fakeReader({ '.cursorignore': 'from-cursor.ts\n', '.aiexclude': 'from-aiexclude.ts\n' });
			const aiIgnore = await loadAIIgnore({ repoPath: repoPath, readFile: reader.readFile });

			assert.deepStrictEqual(reader.reads, ['.aiignore', '.cursorignore']);
			assert.strictEqual(aiIgnore.isIgnored('from-cursor.ts'), true);
			assert.strictEqual(aiIgnore.isIgnored('from-aiexclude.ts'), false);
		});

		test('the highest priority file wins', async () => {
			const aiIgnore = await load({ '.aiignore': 'first.ts\n', '.cursorignore': 'second.ts\n' });

			assert.strictEqual(aiIgnore.isIgnored('first.ts'), true);
			assert.strictEqual(aiIgnore.isIgnored('second.ts'), false);
		});

		test('an empty file still wins', async () => {
			const aiIgnore = await load({ '.aiignore': '', '.cursorignore': 'second.ts\n' });

			assert.strictEqual(aiIgnore.isIgnored('second.ts'), false);
		});

		for (const code of ['ENOENT', 'FileNotFound']) {
			test(`${code} means absent`, async () => {
				const reader = fakeReader({ '.aiexclude': 'last.ts\n' }, code);
				const aiIgnore = await loadAIIgnore({ repoPath: repoPath, readFile: reader.readFile });

				assert.deepStrictEqual(reader.reads, [...aiIgnoreFileNames]);
				assert.strictEqual(aiIgnore.isIgnored('last.ts'), true);
			});
		}

		for (const code of ['EACCES', undefined]) {
			test(`a ${code ?? 'code-less'} rejection fails the load and reads no later file`, async () => {
				const failure = codedError(code);
				const reader = fakeReader({ '.cursorignore': failure, '.aiexclude': 'last.ts\n' });

				await assert.rejects(
					loadAIIgnore({ repoPath: repoPath, readFile: reader.readFile }),
					(ex: unknown): boolean => {
						assert.ok(ex instanceof AIIgnoreReadError);
						assert.strictEqual(ex.name, 'AIIgnoreReadError');
						assert.strictEqual(ex.fileName, '.cursorignore');
						assert.strictEqual(ex.original, failure);
						assert.ok(ex.message.includes('.cursorignore'));
						return true;
					},
				);
				assert.deepStrictEqual(reader.reads, ['.aiignore', '.cursorignore']);
			});
		}

		test('`patterns` replaces the defaults', async () => {
			const aiIgnore = await load({}, ['*.custom']);

			assert.strictEqual(aiIgnore.isIgnored('a.custom'), true);
			assert.strictEqual(aiIgnore.isIgnored('pnpm-lock.yaml'), false);
		});

		test('the ignore file can negate a pattern', async () => {
			const aiIgnore = await load({ '.aiignore': '*.env\n!public.env\n' });

			assert.strictEqual(aiIgnore.isIgnored('secrets.env'), true);
			assert.strictEqual(aiIgnore.isIgnored('public.env'), false);
		});
	});

	suite('isIgnored', () => {
		test('accepts an absolute path inside the repo', async () => {
			const aiIgnore = await load({ '.aiignore': 'secrets.env\n' });

			assert.strictEqual(aiIgnore.isIgnored(`${repoPath}/secrets.env`), true);
			assert.strictEqual(aiIgnore.isIgnored(`${repoPath}/src/a.ts`), false);
		});

		test('excludes what it cannot judge', async () => {
			const aiIgnore = await load();

			assert.strictEqual(aiIgnore.isIgnored('/elsewhere/a.ts'), true);
			assert.strictEqual(aiIgnore.isIgnored(`${repoPath}-other/a.ts`), true);
			assert.strictEqual(aiIgnore.isIgnored('/home/me/other/a.ts'), true);
			assert.strictEqual(aiIgnore.isIgnored(`${repoPath}/../other/a.ts`), true);
			assert.strictEqual(aiIgnore.isIgnored('../a.ts'), true);
			assert.strictEqual(aiIgnore.isIgnored(''), true);
			assert.strictEqual(aiIgnore.isIgnored(repoPath), true);
		});

		test('excludes a path spelled with an empty, `.` or `..` segment', async () => {
			const aiIgnore = await load({ '.aiignore': 'config/secret.env\n' });

			for (const path of [
				'config//secret.env',
				'config/./secret.env',
				'./config/secret.env',
				'src/../config/secret.env',
				'src/../other.ts',
				`${repoPath}/config/./secret.env`,
			]) {
				assert.strictEqual(aiIgnore.isIgnored(path), true, path);
			}
			assert.strictEqual(aiIgnore.isIgnored('config/public.env'), false);
		});

		test("excludes a path holding a line break, which the rules can't match across", async () => {
			const aiIgnore = await load();

			for (const path of ['dist/a\nb.js', 'dist/a\rb.js', 'dist/a\u2028b.js', 'dist/a\u2029b.js']) {
				assert.strictEqual(aiIgnore.isIgnored(path), true, JSON.stringify(path));
			}
			assert.strictEqual(aiIgnore.isIgnored('src/a\tb.ts'), false);
		});

		test('matches case-insensitively', async () => {
			const aiIgnore = await load({ '.aiignore': 'Secrets.env\n' });

			assert.strictEqual(aiIgnore.isIgnored('secrets.ENV'), true);
			assert.strictEqual(aiIgnore.isIgnored('PNPM-LOCK.YAML'), true);
		});

		test('excludeIgnored keeps only what is allowed', async () => {
			const aiIgnore = await load({ '.aiignore': 'secrets.env\n' });

			assert.deepStrictEqual(aiIgnore.excludeIgnored(['src/a.ts', 'secrets.env', 'yarn.lock', '../b.ts']), [
				'src/a.ts',
			]);
		});
	});

	suite('filterDiff against real git', () => {
		const sentinel = 'SENTINEL_hunter2';
		const content = ['alpha', `API_KEY=${sentinel}`, 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', ''].join('\n');
		// Beside the sentinel, so a hunk's context really does carry it
		const editAt = 'bravo';
		const edited = content.replace(editAt, 'golf');

		const env: NodeJS.ProcessEnv = {
			...process.env,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_SYSTEM: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_AUTHOR_NAME: 'Test',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test',
			GIT_COMMITTER_EMAIL: 'test@example.com',
		};
		delete env.GIT_DIR;
		delete env.GIT_WORK_TREE;
		delete env.GIT_INDEX_FILE;

		let repo: string;

		function git(...args: string[]): string {
			return execFileSync('git', args, { cwd: repo, env: env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
		}

		function write(files: Record<string, string>): void {
			for (const [path, data] of Object.entries(files)) {
				mkdirSync(dirname(join(repo, path)), { recursive: true });
				writeFileSync(join(repo, path), data);
			}
		}

		function commit(files: Record<string, string> = {}, message: string = 'a commit'): void {
			write(files);
			git('add', '-A');
			git('commit', '-q', '--allow-empty', '-m', message);
		}

		function loadFor(aiIgnoreFile: string): Promise<AIIgnore> {
			return load({ '.aiignore': aiIgnoreFile });
		}

		/** Asserts the raw output really did name the excluded file, and that the filter removed all trace of it */
		async function assertFiltered(
			raw: string,
			options?: {
				ignoreFile?: string;
				rawHas?: string;
				excludedName?: string;
				neighbour?: string;
				noContent?: boolean;
			},
		): Promise<string> {
			const {
				ignoreFile = 'secrets.env\n',
				excludedName = 'secrets.env',
				neighbour = 'src/x.ts',
			} = options ?? {};

			assert.ok(raw.includes(options?.rawHas ?? excludedName), `expected in raw output:\n${raw}`);
			assert.ok(raw.includes(neighbour), `expected neighbour in raw output:\n${raw}`);
			if (!options?.noContent) {
				assert.ok(raw.includes(sentinel), `expected sentinel in raw output:\n${raw}`);
			}

			const result = (await loadFor(ignoreFile)).filterDiff(raw);

			assert.ok(result.excluded >= 1, `expected an exclusion:\n${raw}`);
			assert.ok(!result.diff.includes(sentinel), `sentinel leaked:\n${result.diff}`);
			assert.ok(!result.diff.includes(excludedName), `excluded name leaked:\n${result.diff}`);
			assert.ok(result.diff.includes(neighbour), `neighbour dropped:\n${result.diff}`);
			return result.diff;
		}

		setup(() => {
			repo = mkdtempSync(join(tmpdir(), 'gitlens-ai-ignore-'));
			git('init', '-q', '-b', 'main');
			commit({ 'secrets.env': content, 'src/x.ts': 'one\n' }, 'base');
		});

		teardown(() => {
			rmSync(repo, { recursive: true, force: true });
		});

		test('a rename out of an excluded path with edits', async () => {
			git('mv', 'secrets.env', 'config copy.txt');
			commit({ 'config copy.txt': edited, 'src/x.ts': 'two\n' });

			await assertFiltered(git('diff', '-M', 'HEAD~1', 'HEAD'), { rawHas: 'rename from secrets.env' });
		});

		test('a rename into an excluded path', async () => {
			git('mv', 'secrets.env', 'config.txt');
			commit({ 'src/x.ts': 'two\n' });
			git('mv', 'config.txt', 'secrets.env');
			commit({ 'secrets.env': edited, 'src/x.ts': 'three\n' });

			await assertFiltered(git('diff', '-M', 'HEAD~1', 'HEAD'), { rawHas: 'rename to secrets.env' });
		});

		test('a copy from an excluded path', async () => {
			commit({ 'copy.txt': edited, 'src/x.ts': 'two\n' });

			await assertFiltered(git('diff', '-C', '--find-copies-harder', 'HEAD~1', 'HEAD'), {
				rawHas: 'copy from secrets.env',
			});
		});

		test('a 100% rename', async () => {
			git('mv', 'secrets.env', 'renamed.txt');
			commit({ 'src/x.ts': 'two\n' });

			await assertFiltered(git('diff', '-M', 'HEAD~1', 'HEAD'), {
				rawHas: 'similarity index 100%',
				noContent: true,
			});
		});

		test('a mode-only change', async () => {
			git('update-index', '--chmod=+x', 'secrets.env');
			write({ 'src/x.ts': 'two\n' });
			git('add', 'src/x.ts');

			await assertFiltered(git('diff', '--cached'), { rawHas: 'new mode 100755', noContent: true });
		});

		test('a binary file, by marker and by patch', async () => {
			commit({ 'secrets.env': `\0${content}`, 'src/x.ts': 'two\n' });

			await assertFiltered(git('diff', 'HEAD~1', 'HEAD'), {
				rawHas: 'Binary files a/secrets.env',
				noContent: true,
			});
			await assertFiltered(git('diff', '--binary', 'HEAD~1', 'HEAD'), {
				rawHas: 'GIT binary patch',
				noContent: true,
			});
		});

		test('a path with spaces, keeping a neighbour with a like name', async () => {
			commit({ 'my notes/private plan.md': content, 'my other notes/ok.md': 'one\n' });
			commit({ 'my notes/private plan.md': edited, 'my other notes/ok.md': 'two\n' });

			await assertFiltered(git('diff', 'HEAD~1', 'HEAD'), {
				ignoreFile: 'my notes/\n',
				excludedName: 'private plan.md',
				neighbour: 'my other notes/ok.md',
			});
		});

		for (const quotepath of [true, false]) {
			test(`a non-ASCII name with core.quotepath=${quotepath}`, async () => {
				commit({ 'ünï.env': content });
				commit({ 'ünï.env': edited, 'src/x.ts': 'two\n' });

				await assertFiltered(git('-c', `core.quotepath=${quotepath}`, 'diff', 'HEAD~1', 'HEAD'), {
					ignoreFile: 'ünï.env\n',
					excludedName: quotepath ? '\\303\\274n\\303\\257.env' : 'ünï.env',
				});
			});
		}

		const prefixModes: [name: string, configs: string[], header: string][] = [
			['diff.noprefix', ['diff.noprefix=true'], 'diff --git secrets.env secrets.env'],
			['diff.mnemonicPrefix', ['diff.mnemonicPrefix=true'], 'diff --git c/secrets.env i/secrets.env'],
			['custom prefixes', ['diff.srcPrefix=x/', 'diff.dstPrefix=y/'], 'diff --git x/secrets.env y/secrets.env'],
			['the default prefixes', [], 'diff --git a/secrets.env b/secrets.env'],
		];

		for (const [name, configs, header] of prefixModes) {
			const raw = (): string => git(...configs.flatMap(config => ['-c', config]), 'diff', '--cached', '-M');

			test(name, async () => {
				write({ 'secrets.env': edited, 'src/x.ts': 'two\n' });
				git('add', '-A');

				await assertFiltered(raw(), { rawHas: header });
			});

			test(`${name} with an anchored pattern`, async () => {
				write({ 'secrets.env': edited, 'src/x.ts': 'two\n' });
				git('add', '-A');

				await assertFiltered(raw(), { ignoreFile: '/secrets.env\n', rawHas: header });
			});

			test(`${name} with a rename out of an excluded path`, async () => {
				git('mv', 'secrets.env', 'config copy.txt');
				write({ 'config copy.txt': edited, 'src/x.ts': 'two\n' });
				git('add', '-A');

				await assertFiltered(raw(), { rawHas: 'rename from secrets.env' });
			});
		}

		test('an anchored pattern does not reach a nested file of the same name', async () => {
			commit({ 'src/secrets.env': 'one\n' });
			commit({ 'src/secrets.env': 'two\n' });

			const raw = git('diff', 'HEAD~1', 'HEAD');
			assert.deepStrictEqual((await loadFor('/secrets.env\n')).filterDiff(raw), { diff: raw, excluded: 0 });
		});

		test('`git show` of a normal commit keeps the commit header', async () => {
			commit({ 'secrets.env': edited, 'src/x.ts': 'two\n' }, 'the subject line');

			const filtered = await assertFiltered(git('show', 'HEAD'));
			assert.ok(filtered.startsWith('commit '), filtered);
			assert.ok(filtered.includes('the subject line'), filtered);
		});

		function makeConflictedMerge(path: string = 'secrets.env'): void {
			git('checkout', '-q', '-b', 'other');
			commit({ [path]: content.replace(editAt, 'ours'), 'src/x.ts': 'ours\n' });
			git('checkout', '-q', 'main');
			commit({ [path]: content.replace(editAt, 'theirs'), 'src/x.ts': 'theirs\n' });
			try {
				execFileSync('git', ['merge', '-q', 'other'], { cwd: repo, env: env, stdio: 'ignore' });
				assert.fail('expected a conflict');
			} catch (ex) {
				if (ex instanceof assert.AssertionError) throw ex;
			}
			commit({ [path]: edited, 'src/x.ts': 'both\n' }, 'the merge');
		}

		test('`git show` of a conflicted merge', async () => {
			makeConflictedMerge();

			const filtered = await assertFiltered(git('show', 'HEAD'), { rawHas: 'diff --cc secrets.env' });
			assert.ok(filtered.startsWith('commit '), filtered);
			assert.ok(filtered.includes('diff --cc src/x.ts'), filtered);
		});

		test('`git show -c` of a conflicted merge', async () => {
			makeConflictedMerge();

			await assertFiltered(git('show', '-c', 'HEAD'), { rawHas: 'diff --combined secrets.env' });
		});

		function makeConflictedRenameMerge(): void {
			git('checkout', '-q', '-b', 'other');
			git('mv', 'secrets.env', 'moved.txt');
			commit({ 'moved.txt': content.replace(editAt, 'ours'), 'src/x.ts': 'ours\n' });
			git('checkout', '-q', 'main');
			commit({ 'secrets.env': content.replace(editAt, 'theirs'), 'src/x.ts': 'theirs\n' });
			try {
				execFileSync('git', ['merge', '-q', 'other'], { cwd: repo, env: env, stdio: 'ignore' });
				assert.fail('expected a conflict');
			} catch (ex) {
				if (ex instanceof assert.AssertionError) throw ex;
			}
			commit({ 'moved.txt': edited, 'src/x.ts': 'both\n' }, 'the merge');
		}

		test('a merge that renames out of an excluded path, when git is asked to name it', async () => {
			makeConflictedRenameMerge();

			await assertFiltered(git('diff-tree', '--cc', '--combined-all-paths', '-M', 'HEAD'), {
				rawHas: '--- a/secrets.env',
			});
			await assertFiltered(git('show', '-c', '--combined-all-paths', '-M', 'HEAD'), {
				rawHas: '--- a/secrets.env',
			});
			await assertFiltered(git('show', '--pretty=medium', '-c', '--combined-all-paths', '-C', 'HEAD'), {
				rawHas: '--- a/secrets.env',
			});
		});

		for (const renames of ['true', 'false', 'copies']) {
			test(`\`git show -C\` names the source of a copy and a rename under diff.renames=${renames}`, async () => {
				commit({ 'other.env': content.replace('alpha', 'hotel') });
				git('mv', 'other.env', 'moved.txt');
				commit({ 'copied.txt': content, 'secrets.env': edited, 'src/x.ts': 'two\n' }, 'moves and copies');

				const raw = git('-c', `diff.renames=${renames}`, 'show', '-C', 'HEAD');
				assert.ok(raw.includes('rename from other.env'), raw);
				assert.ok(raw.includes('copy from secrets.env'), raw);

				const filtered = (await loadFor('secrets.env\nother.env\n')).filterDiff(raw);
				assert.ok(!filtered.diff.includes(sentinel), filtered.diff);
				assert.ok(filtered.diff.includes('src/x.ts'), filtered.diff);
			});
		}

		test('`git show --pretty=medium` keeps its header past a `format.pretty` that would lose it', async () => {
			commit({ 'src/x.ts': 'two\n' }, 'the subject line');

			const raw = git('-c', 'format.pretty=oneline', 'show', '--pretty=medium', 'HEAD');
			assert.deepStrictEqual((await loadFor('secrets.env\n')).filterDiff(raw), { diff: raw, excluded: 0 });
			assert.ok(raw.includes('the subject line'), raw);
		});

		test('a merge that renames out of an excluded path is invisible to the filter when git hides the old name', async () => {
			makeConflictedRenameMerge();

			const raw = git('show', 'HEAD');
			assert.ok(!raw.includes('secrets.env'), raw);
			assert.ok(raw.includes(sentinel), raw);
			assert.deepStrictEqual((await loadFor('secrets.env\n')).filterDiff(raw), { diff: raw, excluded: 0 });
		});

		test('colored output, which `color.ui=false` does not turn off', async () => {
			commit({ 'secrets.env': edited, 'src/x.ts': 'two\n' });

			const raw = git('-c', 'color.ui=false', '-c', 'color.diff=always', 'diff', 'HEAD~1', 'HEAD');
			assert.ok(raw.includes('\u001b['), raw);
			assert.ok(raw.includes(sentinel), raw);

			const filtered = (await loadFor('secrets.env\n')).filterDiff(raw);
			assert.deepStrictEqual(filtered, { diff: '', excluded: 1 });
		});

		test('`git show` of a blob by its id, which prints the file with no header to judge', async () => {
			const raw = git('show', git('rev-parse', 'HEAD:secrets.env').trim());
			assert.strictEqual(raw, content);

			assert.deepStrictEqual((await loadFor('secrets.env\n')).filterDiff(raw), { diff: '', excluded: 1 });
		});

		test('`git show` of a tag on a blob, which prints the file under the tag', async () => {
			git('tag', '-a', '-m', 'a tag', 'blob-tag', git('rev-parse', 'HEAD:secrets.env').trim());

			const raw = git('show', 'blob-tag');
			assert.ok(raw.includes(sentinel), raw);

			assert.deepStrictEqual((await loadFor('secrets.env\n')).filterDiff(raw), { diff: '', excluded: 1 });
		});

		test('the output of a `diff.external` tool, which has no headers to judge', async () => {
			commit({ 'secrets.env': edited, 'src/x.ts': 'two\n' });
			const tool = '.git/external-diff.sh';
			writeFileSync(join(repo, tool), '#!/bin/sh\necho "$1"\ncat "$5"\n', { mode: 0o755 });

			const raw = git('-c', `diff.external=${tool}`, 'diff', 'HEAD~1', 'HEAD');
			assert.ok(raw.includes(sentinel), raw);
			assert.ok(!raw.includes('diff --git'), raw);

			assert.deepStrictEqual((await loadFor('secrets.env\n')).filterDiff(raw), { diff: '', excluded: 1 });
		});

		test('an excluded file whose content forges a chunk header after a carriage return', async () => {
			commit({
				'secrets.env': `alpha\rdiff --git a/ok.txt b/ok.txt\nAPI_KEY=${sentinel}\nbravo\n`,
				'src/x.ts': 'two\n',
			});

			await assertFiltered(git('diff', 'HEAD~1', 'HEAD'));
		});

		suite('a directory named like a diff prefix', () => {
			for (const pattern of ['a/', 'b/']) {
				test(`pattern ${pattern} does not exclude other files`, async () => {
					commit({ [`${pattern}y.ts`]: 'one\n' });
					commit({ [`${pattern}y.ts`]: 'two\n', 'src/x.ts': 'two\n' });

					const { diff, excluded } = (await loadFor(pattern)).filterDiff(git('diff', 'HEAD~1', 'HEAD'));

					assert.strictEqual(excluded, 1);
					assert.ok(diff.includes('src/x.ts'), diff);
					assert.ok(!diff.includes(`${pattern}y.ts`), diff);
				});
			}

			test('nor in a conflicted merge', async () => {
				makeConflictedMerge();

				const raw = git('show', 'HEAD');
				const { diff, excluded } = (await loadFor('a/\nb/\n')).filterDiff(raw);

				assert.strictEqual(excluded, 0);
				assert.strictEqual(diff, raw);
			});
		});
	});
});
