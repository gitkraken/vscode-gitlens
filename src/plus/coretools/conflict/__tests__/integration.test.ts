import * as assert from 'assert';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Uri } from 'vscode';
import { AIError, AIErrorReason } from '@gitlens/ai/errors.js';
import type { Container } from '../../../../container.js';
import type { GitRepositoryService } from '../../../../git/gitRepositoryService.js';
import { ConflictToolsIntegration } from '../integration.js';
import type { Resolution, ResolvedChunk } from '../types.js';

/** The working-tree shape of a one-marker conflict in a file git otherwise merged cleanly. */
const conflicted = [
	'keep-above',
	'<<<<<<< HEAD',
	'timeout = 30',
	'=======',
	'timeout = 60',
	'>>>>>>> incoming',
	'keep-below',
	'',
].join('\n');
/** What the library computes for "take theirs" on that marker — the merged regions survive. */
const merged = ['keep-above', 'timeout = 60', 'keep-below', ''].join('\n');

function resolution(overrides: Partial<Resolution> & Pick<Resolution, 'filePath' | 'strategy'>): Resolution {
	return { content: '', confidence: 0.95, description: 'why', ...overrides };
}

const oneChunk: ResolvedChunk[] = [{ markerIndex: 0, strategy: 'theirs' }];

/**
 * A repo rooted at a temp dir with a recording git runner — enough for `applyBatch` to drive the
 * real `@gitkraken/conflict-tools` apply loop through our port, so the assertions cover what
 * actually lands on disk (and which git commands were reached for).
 */
function makeFakes(repoPath: string) {
	const execs: string[][] = [];
	const svc = {
		path: repoPath,
		createUnsafeGit: () => ({
			run: (args: string[]) => {
				execs.push(args);
				return Promise.resolve({ stdout: '' });
			},
		}),
	} as unknown as GitRepositoryService;

	return { integration: new ConflictToolsIntegration({} as Container), svc: svc, execs: execs };
}

suite('coretools/conflict/ConflictToolsIntegration applyBatch', () => {
	let dir: string;

	setup(async () => {
		dir = await mkdtemp(join(tmpdir(), 'gitlens-conflict-apply-'));
	});

	teardown(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test('writes a chunked take-theirs resolution instead of checking out the whole stage blob', async () => {
		// The library classifies a single-marker "take theirs" as a FILE-level take and applies it with
		// `checkoutFile` — which would replace the file with the incoming blob and revert everything git
		// merged cleanly outside the marker. What's applied must equal the `content` we record as the
		// summary's "AI-resolved" side.
		const { integration, svc, execs } = makeFakes(dir);
		await writeFile(join(dir, 'server.conf'), conflicted);

		await integration.applyBatch({
			svc: svc,
			resolutions: [
				resolution({ filePath: 'server.conf', content: merged, strategy: 'take-theirs', chunks: oneChunk }),
			],
		});

		assert.strictEqual(await readFile(join(dir, 'server.conf'), 'utf8'), merged);
		assert.strictEqual(
			execs.some(a => a[0] === 'checkout'),
			false,
		);
		// Still staged, so the step can be continued
		assert.deepStrictEqual(
			execs.filter(a => a[0] === 'add'),
			[['add', '--', 'server.conf']],
		);
	});

	test('preserves the file’s CRLF line endings when substituting content', async () => {
		const { integration, svc } = makeFakes(dir);
		await writeFile(join(dir, 'server.conf'), conflicted.replace(/\n/g, '\r\n'));

		await integration.applyBatch({
			svc: svc,
			resolutions: [
				resolution({ filePath: 'server.conf', content: merged, strategy: 'take-theirs', chunks: oneChunk }),
			],
		});

		assert.strictEqual(await readFile(join(dir, 'server.conf'), 'utf8'), merged.replace(/\n/g, '\r\n'));
	});

	test('keeps the real checkout for a marker-less take (binary / delete-modify)', async () => {
		// No chunks means the library produced `content: ''` — substituting it would truncate the file,
		// so the stage-blob checkout is the only correct apply.
		const { integration, svc, execs } = makeFakes(dir);
		await writeFile(join(dir, 'icon.bin'), 'original');

		await integration.applyBatch({
			svc: svc,
			resolutions: [
				resolution({ filePath: 'icon.bin', strategy: 'take-ours', confidence: 1, chunks: [] }),
				resolution({ filePath: 'notes.md', strategy: 'take-theirs', confidence: 1 }),
			],
		});

		assert.strictEqual(await readFile(join(dir, 'icon.bin'), 'utf8'), 'original');
		assert.deepStrictEqual(
			execs.filter(a => a[0] === 'checkout'),
			[
				['checkout', '--ours', '--', 'icon.bin'],
				['checkout', '--theirs', '--', 'notes.md'],
			],
		);
	});

	test('never substitutes a deleted resolution — the file is removed, not emptied', async () => {
		const { integration, svc, execs } = makeFakes(dir);
		await writeFile(join(dir, 'gone.txt'), 'original');

		await integration.applyBatch({
			svc: svc,
			resolutions: [resolution({ filePath: 'gone.txt', strategy: 'deleted', confidence: 1, chunks: oneChunk })],
		});

		await assert.rejects(() => readFile(join(dir, 'gone.txt'), 'utf8'));
		assert.deepStrictEqual(execs, []);
	});

	test('never substitutes a skipped resolution — nothing is written or staged', async () => {
		const { integration, svc, execs } = makeFakes(dir);
		await writeFile(join(dir, 'a.txt'), conflicted);

		await integration.applyBatch({
			svc: svc,
			resolutions: [resolution({ filePath: 'a.txt', content: merged, strategy: 'skipped', chunks: [] })],
		});

		assert.strictEqual(await readFile(join(dir, 'a.txt'), 'utf8'), conflicted);
		assert.deepStrictEqual(execs, []);
	});

	test('substitution is scoped to the batch it was built from', async () => {
		// The map lives on the per-call port, so a later batch that takes the same path without chunks
		// must fall back to the real checkout rather than reusing the earlier content.
		const { integration, svc, execs } = makeFakes(dir);
		await writeFile(join(dir, 'server.conf'), conflicted);

		await integration.applyBatch({
			svc: svc,
			resolutions: [
				resolution({ filePath: 'server.conf', content: merged, strategy: 'take-theirs', chunks: oneChunk }),
			],
		});
		await integration.applyBatch({
			svc: svc,
			resolutions: [resolution({ filePath: 'server.conf', strategy: 'take-theirs', confidence: 1 })],
		});

		assert.deepStrictEqual(
			execs.filter(a => a[0] === 'checkout'),
			[['checkout', '--theirs', '--', 'server.conf']],
		);
	});
});

/** A scripted AI response for {@link makeAiFakes}. */
interface ScriptedResponse {
	text?: string;
	toolCalls?: { id: string; name: string; args: Record<string, unknown>; providerSignature?: string }[];
	toolsRejected?: boolean;
	/** Retry count to request messages at, mimicking a provider shrinking its input budget */
	retries?: number;
}

/** The JSON shape `parseModelResponse` expects for a single-marker resolution. */
const takeTheirsResponse = JSON.stringify({
	description: 'Incoming raises the timeout; kept it.',
	chunks: [{ markerIndex: 0, strategy: 'theirs', confidence: 0.95, reason: 'newer value' }],
});

/**
 * A `Container` whose `ai.sendRequest` replays `responses` in order, recording the messages and tool
 * definitions each call received. Drives the real `@gitkraken/conflict-tools` resolver loop through
 * our model port, so the assertions cover the actual tool round-trip rather than a mock of it.
 */
function makeAiFakes(responses: ScriptedResponse[], options?: { supportsTools?: boolean }) {
	const model = {
		id: 'test-model',
		name: 'Test Model',
		maxTokens: { input: 100000, output: 8192 },
		provider: { id: 'gitkraken', name: 'GitKraken' },
	};

	const seenMessages: { role: string; content: string; toolCallId?: string; toolCalls?: unknown[] }[][] = [];
	const seenTools: (readonly { name: string }[] | undefined)[] = [];
	const seenReporting: Record<string, unknown>[] = [];
	const seenOptions: { conversationId?: string }[] = [];
	let call = 0;

	const ai = {
		sendRequest: async (
			_action: unknown,
			_model: unknown,
			// biome-ignore lint/suspicious/noExplicitAny: test double for the AIRequestProvider shape
			provider: any,
			_source: unknown,
			// biome-ignore lint/suspicious/noExplicitAny: test double for the sendRequest options
			opts: any,
		) => {
			const scriptedRetries = responses[call]?.retries ?? 0;
			// The real service passes the pending event's own data here, so keep it to assert write-backs.
			const reporting: Record<string, unknown> = {};
			seenReporting.push(reporting);
			seenOptions.push(opts);
			const messages = await provider.getMessages(model, reporting, {}, model.maxTokens.input, scriptedRetries);
			seenMessages.push(messages);
			// Mirror the service's own capability gate: tools are dropped for providers that can't carry them
			seenTools.push(options?.supportsTools === false ? undefined : opts?.tools);

			const scripted = responses[call++] ?? { text: takeTheirsResponse };
			return {
				model: model,
				promise: Promise.resolve({
					id: `rsp-${call}`,
					content: scripted.text ?? '',
					model: model,
					toolCalls: options?.supportsTools === false ? undefined : scripted.toolCalls,
					toolsRejected: scripted.toolsRejected,
					result: undefined,
				}),
			};
		},
	};

	return {
		container: {
			ai: ai,
			git: { getAbsoluteUri: (path: string) => Uri.file(path) },
		} as unknown as Container,
		seenMessages: seenMessages,
		seenTools: seenTools,
		seenReporting: seenReporting,
		seenOptions: seenOptions,
		callCount: () => call,
	};
}

/** A `GitError`-shaped rejection: the fields {@link isNoMatchExit} and the port's error handling read. */
function gitFailure(exitCode: number, stderr = ''): Promise<never> {
	return Promise.reject(
		Object.assign(new Error(stderr || `Command failed with exit code ${exitCode}`), {
			exitCode: exitCode,
			stdout: '',
			stderr: stderr,
		}),
	);
}

/** The commits the fake `cat-file` of {@link makeToolGitFakes} resolves, by the names the tests pass. */
const fakeShas = {
	HEAD: '1'.repeat(40),
	a: '2'.repeat(40),
	b: '3'.repeat(40),
	abc123: '4'.repeat(40),
	REBASE_HEAD: '5'.repeat(40),
	':/fix': '6'.repeat(40),
	'HEAD^{/fix: typo}': '7'.repeat(40),
	mergeBase: '8'.repeat(40),
} as const;
const fakeTagSha = '9'.repeat(40);
const fakeBlobSha = 'a'.repeat(40);
const fakeTreeSha = 'c'.repeat(40);

/** Names the fake `cat-file` answers as something other than a commit, as git does. */
const fakeObjects: Record<string, string> = {
	v1: `tag ${fakeTagSha}`,
	[`${fakeTagSha}^{commit}`]: `commit ${fakeShas.abc123}`,
	[fakeBlobSha]: `blob ${fakeBlobSha}`,
	[fakeTreeSha]: `tree ${fakeTreeSha}`,
	'HEAD:dist/bundle.js': `blob ${fakeBlobSha}`,
	':0:dist/bundle.js': `blob ${fakeBlobSha}`,
	'HEAD^{/fix: typo}:dist/bundle.js': `blob ${fakeBlobSha}`,
	'HEAD@{10:30}:dist/bundle.js': `blob ${fakeBlobSha}`,
	'HEAD:./secrets.env': `blob ${fakeBlobSha}`,
	':./secrets.env': `blob ${fakeBlobSha}`,
	'HEAD^{/[:/]*}:config/secret.env': `blob ${fakeBlobSha}`,
	'HEAD:dist': `tree ${fakeTreeSha}`,
	'HEAD~1:dist': `tree ${fakeTreeSha}`,
};

const fakeCommitsByName = new Map<string, string>(Object.entries(fakeShas));
const fakeCommits = new Set<string>(Object.values(fakeShas));

/** What `git cat-file --batch-check=%(objecttype) %(objectname)` prints for one input line: a commit SHA names
 *  itself, as the library's `merge-base` output does when fed back into `diff`. */
function catFileLine(name: string): string {
	const sha = fakeCommitsByName.get(name) ?? (fakeCommits.has(name) ? name : undefined);
	if (sha != null) return `commit ${sha}`;

	return fakeObjects[name] ?? `${name} missing`;
}

/**
 * A repo-rooted fake whose git runner answers the read commands the resolver's tools issue.
 *
 * `run` overrides the default answers per command (returning `undefined` falls through), so a test can
 * script a git failure or an oversized payload for one op without restating the rest.
 */
function makeToolGitFakes(
	repoPath: string,
	container: Container,
	run?: (args: string[]) => Promise<{ stdout: string }> | undefined,
) {
	const execs: string[][] = [];
	const stdins: (string | undefined)[] = [];
	const configs: (readonly string[] | undefined)[] = [];
	const svc = {
		path: repoPath,
		createUnsafeGit: () => ({
			run: (args: string[], options?: { configs?: readonly string[]; stdin?: string }) => {
				execs.push(args);
				stdins.push(options?.stdin);
				configs.push(options?.configs);
				const scripted = run?.(args);
				if (scripted != null) return scripted;

				if (args[0] === 'cat-file') {
					const names = (options?.stdin ?? '').split('\n').slice(0, -1);
					return Promise.resolve({ stdout: names.map(n => `${catFileLine(n)}\n`).join('') });
				}
				if (args[0] === 'merge-base') return Promise.resolve({ stdout: `${fakeShas.mergeBase}\n` });
				if (args[0] === 'grep') return Promise.resolve({ stdout: 'src/other.ts\x0012\x00useTimeout()\n' });
				return Promise.resolve({ stdout: '' });
			},
		}),
	} as unknown as GitRepositoryService;

	return {
		integration: new ConflictToolsIntegration(container),
		svc: svc,
		execs: execs,
		stdins: stdins,
		configs: configs,
		shas: fakeShas,
	};
}

suite('coretools/conflict repo-consultation tool loop', () => {
	let dir: string;

	setup(async () => {
		dir = await mkdtemp(join(tmpdir(), 'gitlens-conflict-tools-'));
	});

	teardown(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	async function extractOne(integration: ConflictToolsIntegration, svc: GitRepositoryService) {
		await writeFile(join(dir, 'server.conf'), conflicted);
		const conflict = await integration.extract({ svc: svc, filePath: 'server.conf' });
		assert.notStrictEqual(conflict, null, 'expected the fixture to parse as a conflict');
		return conflict!;
	}

	test('advertises the six read-only tools and dispatches a tool call to git', async () => {
		// The whole point of the issue: the model must be offered tools, and a tool call must reach the
		// repository instead of being dropped on the floor.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'is it still used?', pattern: 'useTimeout' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		const resolution = await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.deepStrictEqual(
			ai.seenTools[0]?.map(t => t.name).sort(),
			['blame', 'diff', 'grep', 'log', 'show', 'show_file_at_ref'],
			'all six read-only tools should be advertised',
		);
		assert.deepStrictEqual(
			execs.filter(a => a[0] === 'grep'),
			[['grep', '-I', '-n', '-z', '-e', 'useTimeout', '--']],
			'the tool call should reach git as a read-only grep',
		);
		assert.strictEqual(resolution.metrics?.toolCallCount, 1);
		assert.strictEqual(resolution.strategy, 'take-theirs');
	});

	test('replays the assistant tool-call turn and the tool result with its id', async () => {
		// An assistant turn carrying only tool calls used to be dropped entirely, leaving a tool result
		// with no matching request — a 400 from both OpenAI and Anthropic.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'why', pattern: 'useTimeout' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const second = ai.seenMessages[1];
		const assistant = second.find(m => m.role === 'assistant');
		assert.strictEqual(assistant?.toolCalls?.length, 1, 'the tool-call turn must survive');
		const tool = second.find(m => m.role === 'tool');
		assert.strictEqual(tool?.toolCallId, 'c1', 'the tool result must reference the call it answers');
	});

	test('round-trips the provider signature onto the next assistant turn', async () => {
		// The GitKraken proxy's `thought_signature` has nowhere to live on the library's ToolCall, so we
		// stash it by id. Anthropic rejects a tool result whose preceding turn dropped it.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'grep', args: { reason: 'why', pattern: 'x' }, providerSignature: 'sig-abc' },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const assistant = ai.seenMessages[1].find(m => m.role === 'assistant');
		assert.deepStrictEqual(
			(assistant?.toolCalls as { providerSignature?: string }[])?.[0]?.providerSignature,
			'sig-abc',
		);
	});

	test('falls back to flattened text for a provider without tool support', async () => {
		// The pre-tool behavior must still resolve: no `tool` role reaches the provider, and the result
		// is carried as plain text.
		const ai = makeAiFakes([{ text: takeTheirsResponse }], { supportsTools: false });
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		const resolution = await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.strictEqual(resolution.strategy, 'take-theirs');
		assert.strictEqual(
			ai.seenMessages.flat().some(m => m.role === 'tool'),
			false,
			'no tool-role message should reach a provider that cannot carry one',
		);
	});

	test('stops offering tools for the rest of the session once a provider rejects them', async () => {
		const ai = makeAiFakes([{ text: '', toolsRejected: true }, { text: takeTheirsResponse }]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.notStrictEqual(ai.seenTools[0], undefined, 'the first attempt should still offer tools');
		assert.strictEqual(ai.seenTools[1], undefined, 'the retry must not re-offer rejected tools');
	});

	test('drops the oldest tool round-trip as a unit when the context window is retried', async () => {
		// A provider retry means the previous attempt overflowed. Dropping a tool result without its
		// assistant turn would leave an orphaned tool_call_id — a 400 from both OpenAI and Anthropic.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'why', pattern: 'x' } }] },
			{ text: takeTheirsResponse, retries: 1 },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const retried = ai.seenMessages[1];
		assert.strictEqual(
			retried.some(m => m.role === 'tool'),
			false,
			'the tool result must go with its assistant turn',
		);
		assert.strictEqual(
			retried.some(m => (m.toolCalls?.length ?? 0) > 0),
			false,
			'the assistant tool-call turn must be dropped too',
		);
		assert.strictEqual(
			retried.some(m => m.content.includes('Earlier tool results were omitted')),
			true,
			'the model should be told why its earlier findings are gone',
		);
	});

	test('blocks a tool read of an excluded path but not the file being resolved', async () => {
		// Exclusions must cover the extra context AI pulls in. The conflicted file itself stays in scope:
		// the library reads it internally (extraction, and the prompt's three-way diff), and blinding
		// those while still sending its markers would degrade the resolution without protecting anything.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show_file_at_ref', args: { reason: 'r', ref: 'HEAD', path: 'dist/bundle.js' } },
					{ id: 'c2', name: 'show_file_at_ref', args: { reason: 'r', ref: 'HEAD', path: 'server.conf' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, shas } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const results = ai.seenMessages[1].filter(m => m.role === 'tool');
		const excluded = results.find(m => m.toolCallId === 'c1');
		assert.strictEqual(
			excluded?.content.includes('excluded by the AI file-exclusion rules'),
			true,
			'a default-excluded path (dist/**) must not be read',
		);
		assert.strictEqual(
			execs.some(a => a[0] === 'show' && a.some(arg => arg.endsWith('dist/bundle.js'))),
			false,
			'the excluded path must never reach git',
		);
		assert.strictEqual(
			execs.some(a => a[0] === 'show' && a[1] === `${shas.HEAD}:server.conf`),
			true,
			'the file being resolved stays readable, at the commit its ref resolved to',
		);
	});

	test('strips a rename out of an excluded path from an unscoped show, and asks git to name every side of a merge', async () => {
		await writeFile(join(dir, '.aiignore'), 'secrets.env\n');
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'show', args: { reason: 'what changed', sha: 'abc123' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, shas } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' && args.at(-1) === fakeShas.abc123
				? Promise.resolve({
						stdout: [
							'commit abc123',
							'',
							'    Moves the config',
							'',
							'diff --git a/secrets.env b/config copy.txt',
							'similarity index 87%',
							'rename from secrets.env',
							'rename to config copy.txt',
							'--- a/secrets.env',
							'+++ b/config copy.txt\t',
							'@@ -1,2 +1,2 @@',
							' API_KEY=hunter2',
							'-old',
							'+new',
							'diff --git a/src/a.ts b/src/a.ts',
							'--- a/src/a.ts',
							'+++ b/src/a.ts',
							'@@ -1 +1 @@',
							'-one',
							'+two',
							'',
						].join('\n'),
					})
				: undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const content = ai.seenMessages[1].find(m => m.toolCallId === 'c1')?.content ?? '';
		assert.strictEqual(content.includes('hunter2'), false, 'the renamed file’s lines must not reach the model');
		assert.strictEqual(content.includes('Moves the config'), true, 'the commit header stays');
		assert.strictEqual(content.includes('src/a.ts'), true, 'the allowed file stays');
		assert.deepStrictEqual(
			execs.find(a => a[0] === 'show' && a.at(-1) === shas.abc123),
			['show', '--pretty=medium', '-c', '--combined-all-paths', '-C', shas.abc123],
		);
	});

	test('forces the color and diff-prefix settings that would hide or move paths from the exclusion checks', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'grep', args: { reason: 'still used?', pattern: 'useTimeout' } },
					{ id: 'c2', name: 'diff', args: { reason: 'what changed', from: 'a', to: 'b' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, configs } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const command of ['cat-file', 'diff', 'grep']) {
			assert.strictEqual(
				execs.some(a => a[0] === command),
				true,
				command,
			);
		}
		for (const config of configs) {
			const forced = (config ?? []).filter((_, i, all) => all[i - 1] === '-c');
			for (const setting of [
				'color.diff=false',
				'color.grep=false',
				// A user's `o/x/` prefix would make the diff filter judge `x/<path>` instead of `<path>`
				'diff.noprefix=false',
				'diff.mnemonicPrefix=false',
				'diff.srcPrefix=a/',
				'diff.dstPrefix=b/',
			]) {
				assert.strictEqual(forced.includes(setting), true, setting);
			}
		}
	});

	test('refuses a show whose object name reads a file directly, and reads files only through show_file_at_ref', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'read it', sha: 'HEAD:dist/bundle.js' } },
					{ id: 'c2', name: 'show', args: { reason: 'read it', sha: ':0:dist/bundle.js' } },
					{
						id: 'c3',
						name: 'show_file_at_ref',
						args: { reason: 'read it', ref: 'HEAD', path: 'src/app.ts' },
					},
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, shas } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const results = ai.seenMessages[1].filter(m => m.role === 'tool');
		for (const id of ['c1', 'c2']) {
			assert.strictEqual(results.find(m => m.toolCallId === id)?.content.includes('Not a commit'), true, id);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show' && a.some(arg => arg.endsWith('dist/bundle.js'))),
			false,
			'the excluded path must never reach git',
		);
		assert.strictEqual(
			execs.some(a => a[0] === 'show' && a.at(-1) === `${shas.HEAD}:src/app.ts`),
			true,
			'an allowed file stays readable',
		);
	});

	test('refuses an object name whose rev holds a colon of its own', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'read it', sha: 'HEAD^{/fix: typo}:dist/bundle.js' } },
					{ id: 'c2', name: 'show', args: { reason: 'read it', sha: 'HEAD@{10:30}:dist/bundle.js' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const results = ai.seenMessages[1].filter(m => m.role === 'tool');
		for (const id of ['c1', 'c2']) {
			assert.strictEqual(results.find(m => m.toolCallId === id)?.content.includes('Not a commit'), true, id);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show'),
			false,
			'the excluded path must never reach git',
		);
	});

	test('returns an allowed file read at a ref as is, though its lines read like a diff', async () => {
		const file =
			'title\n--- a heading\n@@ -1 +1 @@\n\u001b[1mbold\u001b[m\ndiff --git a/dist/x.js b/dist/x.js\n+kept\n';
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show_file_at_ref', args: { reason: 'read it', ref: 'HEAD', path: 'notes.md' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: file }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.strictEqual(ai.seenMessages[1].find(m => m.toolCallId === 'c1')?.content, file);
	});

	test('sends nothing for a blob or tree named by its id, which has no path to judge', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'read it', sha: fakeBlobSha } },
					{ id: 'c2', name: 'show', args: { reason: 'read it', sha: fakeTreeSha } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: 'API_KEY=hunter2\n' }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const id of ['c1', 'c2']) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${id}: the object must not reach the model`);
			assert.strictEqual(content.includes('Not a commit'), true, content);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show'),
			false,
			'neither object may reach git',
		);
	});

	test('strips excluded files from a show or diff whose path matches more than one file', async () => {
		await writeFile(join(dir, '.aiignore'), 'config/secrets.env\n');
		const patch = [
			'diff --git a/config/secrets.env b/config/secrets.env',
			'--- a/config/secrets.env',
			'+++ b/config/secrets.env',
			'@@ -1 +1 @@',
			'-API_KEY=hunter1',
			'+API_KEY=hunter2',
			'diff --git a/config/app.json b/config/app.json',
			'--- a/config/app.json',
			'+++ b/config/app.json',
			'@@ -1 +1 @@',
			'-one',
			'+two',
			'',
		].join('\n');
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'a directory', sha: 'abc123', path: 'config' } },
					{ id: 'c2', name: 'diff', args: { reason: 'a directory', from: 'a', to: 'b', path: 'config' } },
					{ id: 'c3', name: 'diff', args: { reason: 'a glob', from: 'a', to: 'b', path: 'config/*' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' || args[0] === 'diff' ? Promise.resolve({ stdout: patch }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const id of ['c1', 'c2', 'c3']) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${id}: the excluded file must not reach the model`);
			assert.strictEqual(content.includes('config/app.json'), true, `${id}: the allowed file stays`);
		}
	});

	test('keeps a show of the file being resolved out of the exclusion filter', async () => {
		await writeFile(join(dir, '.aiignore'), 'server.conf\n');
		const patch = 'diff --git a/server.conf b/server.conf\n@@ -1 +1 @@\n-old\n+new\n';
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'show', args: { reason: 'r', sha: 'abc123', path: 'server.conf' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: patch }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.strictEqual(ai.seenMessages[1].find(m => m.toolCallId === 'c1')?.content, patch);
	});

	test('runs `git diff` for a tool call with copy detection and without an external diff tool', async () => {
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'diff', args: { reason: 'r', from: 'a', to: 'b' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, shas } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.deepStrictEqual(
			execs.find(a => a[0] === 'diff'),
			['diff', '--no-ext-diff', '-C', shas.a, shas.b],
		);
	});

	test('refuses a ref that would reach git as an option', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'log', args: { reason: 'r', ref: '-p' } },
					{ id: 'c2', name: 'show', args: { reason: 'r', sha: '--output=pwned' } },
					{ id: 'c3', name: 'diff', args: { reason: 'r', from: '--output=pwned', to: 'HEAD' } },
					{ id: 'c4', name: 'diff', args: { reason: 'r', from: 'HEAD', to: '--no-index' } },
					{ id: 'c5', name: 'blame', args: { reason: 'r', path: 'src/a.ts', ref: '--contents=/etc/passwd' } },
					{ id: 'c6', name: 'show_file_at_ref', args: { reason: 'r', path: 'a.ts', ref: '--output=pwned' } },
					{ id: 'c7', name: 'grep', args: { reason: 'r', pattern: 'x', ref: '--output=pwned' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const results = ai.seenMessages[1].filter(m => m.role === 'tool');
		for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']) {
			assert.strictEqual(results.find(m => m.toolCallId === id)?.content.includes('Not a commit'), true, id);
		}
		assert.strictEqual(
			execs.some(a => a.some(arg => arg === '-p' || arg.includes('--output') || arg.includes('--contents'))),
			false,
			'an option must never reach git',
		);
	});

	test('refuses a diff or grep over a `<rev>:<dir>`, whose paths no rule can recognize', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'diff', args: { reason: 'r', from: 'HEAD~1:dist', to: 'HEAD:dist' } },
					{ id: 'c2', name: 'grep', args: { reason: 'r', pattern: 'API_KEY', ref: 'HEAD:dist' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const results = ai.seenMessages[1].filter(m => m.role === 'tool');
		for (const id of ['c1', 'c2']) {
			assert.strictEqual(results.find(m => m.toolCallId === id)?.content.includes('Not a commit'), true, id);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'diff' || a[0] === 'grep'),
			false,
			'neither may reach git',
		);
	});

	test('filters a show of a `:/<text>` commit search, and refuses a range, which show does not take', async () => {
		await writeFile(join(dir, '.aiignore'), 'secrets.env\n');
		const patch = [
			'commit abc123',
			'Author: A <a@example.com>',
			'',
			'    fix: rotate keys',
			'',
			'diff --git a/secrets.env b/secrets.env',
			'--- a/secrets.env',
			'+++ b/secrets.env',
			'@@ -1 +1 @@',
			'-API_KEY=hunter1',
			'+API_KEY=hunter2',
			'diff --git a/app.json b/app.json',
			'--- a/app.json',
			'+++ b/app.json',
			'@@ -1 +1 @@',
			'-one',
			'+two',
			'',
		].join('\n');
		const shas = [':/fix', 'HEAD~1..:/fix', ':/fix..HEAD'];
		const ai = makeAiFakes([
			{ toolCalls: shas.map((sha, i) => ({ id: `c${i}`, name: 'show', args: { reason: 'r', sha: sha } })) },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: patch }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const sha of shas) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === `c${shas.indexOf(sha)}`)?.content ?? '';
			assert.strictEqual(
				content.includes('hunter2'),
				false,
				`${sha}: the excluded file must not reach the model`,
			);
			if (sha === ':/fix') {
				assert.strictEqual(content.includes('app.json'), true, `${sha}: the allowed file stays`);
			} else {
				assert.strictEqual(content.includes('Not a commit'), true, `${sha}: a range is refused`);
			}
		}
		assert.deepStrictEqual(
			execs.filter(a => a[0] === 'show').map(a => a.at(-1)),
			[fakeShas[':/fix']],
			'only the resolved search reaches git, as its SHA',
		);
	});

	test('refuses a show of an excluded file spelled with a leading `./`', async () => {
		await writeFile(join(dir, '.aiignore'), 'secrets.env\n');
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'r', sha: 'HEAD:./secrets.env' } },
					{ id: 'c2', name: 'show', args: { reason: 'r', sha: ':./secrets.env' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: 'API_KEY=hunter2\n' }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const id of ['c1', 'c2']) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${id}: the excluded file must not reach the model`);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show'),
			false,
			'neither read may reach git',
		);
	});

	test('filters grep results under a ref that holds a colon of its own', async () => {
		const ref = 'HEAD^{/fix: typo}';
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'r', pattern: 'API_KEY', ref: ref } }] },
			{ text: takeTheirsResponse },
		]);
		const sha = fakeShas[ref];
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep'
				? Promise.resolve({
						stdout: `${sha}:dist/bundle.js\x001\x00API_KEY=hunter2\n${sha}:src/a.ts\x001\x00API_KEY=allowed\n`,
					})
				: undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const content = ai.seenMessages[1].find(m => m.toolCallId === 'c1')?.content ?? '';
		assert.strictEqual(content.includes('hunter2'), false, 'the excluded file’s match must not reach the model');
		assert.strictEqual(
			content.includes(`${ref}:src/a.ts:1:API_KEY=allowed`),
			true,
			'the allowed file’s match stays',
		);
	});

	test('returns an error instead of content when an ignore file exists but cannot be read', async () => {
		// A directory is a read failure that isn't "not found", on every platform and for any user
		await mkdir(join(dir, '.aiignore'));
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'show', args: { reason: 'what changed', sha: 'abc123' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' && args.at(-1) === fakeShas.abc123
				? Promise.resolve({ stdout: 'diff --git a/src/a.ts b/src/a.ts\n+API_KEY=hunter2\n' })
				: undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const content = ai.seenMessages[1].find(m => m.toolCallId === 'c1')?.content ?? '';
		assert.strictEqual(content.includes('hunter2'), false, 'nothing may reach the model');
		assert.strictEqual(content.includes('.aiignore'), true, 'the error names the file');
	});

	test('reports an empty grep as "no matches" rather than as a tool error', async () => {
		// `git grep` exits 1 with no output when nothing matched, and the port throws on any non-zero
		// exit — so without special handling the model gets an opaque command-failure string flagged as
		// an error. "This symbol is referenced nowhere else" is usually the most useful answer grep can
		// give; it must not be indistinguishable from a broken search.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'still used?', pattern: 'useTimeout' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep' ? gitFailure(1) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const result = ai.seenMessages[1].find(m => m.role === 'tool');
		assert.strictEqual(
			result?.content,
			'[No matches. The pattern does not appear anywhere in the searched scope.]',
		);
	});

	test('still surfaces a genuine grep failure as an error', async () => {
		// Only a clean exit-1-with-no-output is an empty result. A failure exits 128 and writes to
		// stderr — that has to keep reaching the model as the failure it is, or it would read as proof
		// the symbol is absent.
		const ai = makeAiFakes([
			{
				toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'still used?', pattern: 'x', ref: 'HEAD' } }],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep' ? gitFailure(128, 'fatal: unable to read tree') : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const result = ai.seenMessages[1].find(m => m.role === 'tool');
		assert.strictEqual(result?.content, 'fatal: unable to read tree');
	});

	test('filters excluded paths out of grep results, including paths containing colons', async () => {
		// `grep` takes no path argument, so exclusions apply to its output — and that filter used to
		// split on `:`, so a path like `dist/a:b.js` parsed as `dist/a` and an excluded file's matched
		// line leaked to the provider. `-z` NUL-terminates the path and line number, making the parse
		// exact; the surviving lines are re-emitted in the conventional colon format.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { reason: 'still used?', pattern: 'useTimeout' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep'
				? Promise.resolve({
						stdout:
							'dist/a:b.js\x001\x00useTimeout() // excluded, colon path\n' +
							'src/uses:colons.ts\x0012\x00useTimeout()\n' +
							'src/plain.ts\x003\x00useTimeout()\n',
					})
				: undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const result = ai.seenMessages[1].find(m => m.role === 'tool');
		assert.strictEqual(
			result?.content.includes('dist/a:b.js'),
			false,
			'a default-excluded path (dist/**) must not leak through grep output, even with a colon in it',
		);
		assert.strictEqual(
			result?.content.includes('src/uses:colons.ts:12:useTimeout()'),
			true,
			'an allowed colon-containing path survives, re-emitted as path:line:text',
		);
		assert.strictEqual(result?.content.includes('src/plain.ts:3:useTimeout()'), true);
	});

	test('filters excluded paths out of a ref-scoped grep, stripping the searched SHA off each path', async () => {
		// A commit search prefixes every result with `<sha>:`, the SHA the ref resolved to, so stripping exactly
		// that leaves the path whatever colons it holds. The model sees its own ref in its place.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'grep', args: { reason: 'still used?', pattern: 'useTimeout', ref: 'HEAD' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep'
				? Promise.resolve({
						stdout:
							`${fakeShas.HEAD}:dist/a:b.js\x001\x00useTimeout()\n` +
							`${fakeShas.HEAD}:src/uses:colons.ts\x0012\x00useTimeout()\n`,
					})
				: undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const result = ai.seenMessages[1].find(m => m.role === 'tool');
		assert.strictEqual(result?.content.includes('dist/a:b.js'), false);
		assert.strictEqual(result?.content.includes('HEAD:src/uses:colons.ts:12:useTimeout()'), true);
	});

	test('refuses a grep ref that git would read as a pathspec or an object other than a commit', async () => {
		// Git reads a non-revision as a pathspec and prints `path\0line\0text` with no ref prefix, which a
		// filter expecting one couldn't judge; a tree or blob prints paths relative to itself.
		const refs = ['.', 'config', '*.env', fakeTreeSha, fakeBlobSha];
		const ai = makeAiFakes([
			{
				toolCalls: refs.map((ref, i) => ({
					id: `c${i}`,
					name: 'grep',
					args: { reason: 'r', pattern: 'API_KEY', ref: ref },
				})),
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep' ? Promise.resolve({ stdout: 'config/secret.env\x001\x00API_KEY=hunter2\n' }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const [i, ref] of refs.entries()) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === `c${i}`)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${ref}: nothing may reach the model`);
			assert.strictEqual(content.includes('Not a commit'), true, `${ref}: ${content}`);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'grep'),
			false,
			'none may reach git',
		);
	});

	test('refuses a show of a file named through a brace form or by its blob id, even scoped to the file being resolved', async () => {
		// Scoped to the file being resolved, a show skips the exclusion filter, so its object must be a commit:
		// `git show <blob> -- <path>` prints the blob whatever the path.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{
						id: 'c1',
						name: 'show',
						args: { reason: 'r', sha: 'HEAD^{/[:/]*}:config/secret.env', path: 'server.conf' },
					},
					{ id: 'c2', name: 'show', args: { reason: 'r', sha: fakeBlobSha, path: 'server.conf' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: 'API_KEY=hunter2\n' }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const id of ['c1', 'c2']) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${id}: the blob must not reach the model`);
			assert.strictEqual(content.includes('Not a commit'), true, `${id}: ${content}`);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show'),
			false,
			'neither may reach git',
		);
	});

	test('reads a file at the commit its ref resolves to, so the ref cannot carry part of the path', async () => {
		// Joined as `<ref>:<path>`, `HEAD@{now` and `}:config/secret.env` read `HEAD@{now:}:config/secret.env`,
		// while the exclusion check judged `}:config/secret.env`. A line break would feed `cat-file` a second name.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{
						id: 'c1',
						name: 'show_file_at_ref',
						args: { reason: 'r', ref: 'HEAD@{now', path: '}:config/secret.env' },
					},
					{
						id: 'c2',
						name: 'show_file_at_ref',
						args: { reason: 'r', ref: 'HEAD\nHEAD:config/secret.env', path: 'server.conf' },
					},
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, stdins } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'show' ? Promise.resolve({ stdout: 'API_KEY=hunter2\n' }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		for (const id of ['c1', 'c2']) {
			const content = ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
			assert.strictEqual(content.includes('hunter2'), false, `${id}: the file must not reach the model`);
			assert.strictEqual(content.includes('Not a commit'), true, `${id}: ${content}`);
		}
		assert.strictEqual(
			execs.some(a => a[0] === 'show'),
			false,
			'neither may reach git',
		);
		assert.strictEqual(
			stdins.some(s => s?.includes('config/secret.env')),
			false,
			'the second line never reaches cat-file',
		);
	});

	test('passes the file being resolved to git as a literal path, and any other path as a pathspec', async () => {
		// The file being resolved skips the exclusion filter, so a glob character in its name must not widen
		// what git matches. Any other path stays a pathspec, whose output the filter judges.
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'show', args: { reason: 'r', sha: 'abc123', path: 'server.conf' } },
					{ id: 'c2', name: 'diff', args: { reason: 'r', from: 'a', to: 'b', path: 'config/*' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, shas } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{
				svc: svc,
				conflict: conflict,
				context: { refs: { ours: 'HEAD', theirs: 'REBASE_HEAD' } },
				conversationId: 'conv-1',
			},
			{ source: 'graph' },
		);

		assert.deepStrictEqual(
			execs.find(a => a[0] === 'show'),
			['show', '--pretty=medium', '-c', '--combined-all-paths', '-C', shas.abc123, '--', ':(literal)server.conf'],
		);
		const diffs = execs.filter(a => a[0] === 'diff');
		for (const theirs of [shas.HEAD, shas.REBASE_HEAD]) {
			assert.strictEqual(
				diffs.some(
					a =>
						JSON.stringify(a) ===
						JSON.stringify([
							'diff',
							'--no-ext-diff',
							'-C',
							shas.mergeBase,
							theirs,
							'--',
							':(literal)server.conf',
						]),
				),
				true,
				`the prompt's three-way diff against ${theirs}`,
			);
		}
		assert.strictEqual(
			diffs.some(
				a =>
					JSON.stringify(a) ===
					JSON.stringify(['diff', '--no-ext-diff', '-C', shas.a, shas.b, '--', 'config/*']),
			),
			true,
			'the tool call’s glob stays a pathspec',
		);
	});

	test('resolves both sides of a log range, peels a tag, and refuses any other form', async () => {
		const refs = ['a..b', 'a...b', 'a..', 'v1', '..', 'a..nope', '^a', 'a^!', '-p'];
		const ai = makeAiFakes([
			{ toolCalls: refs.map((ref, i) => ({ id: `c${i}`, name: 'log', args: { reason: 'r', ref: ref } })) },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc, execs, stdins, shas } = makeToolGitFakes(dir, ai.container);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.deepStrictEqual(
			execs
				.filter(a => a[0] === 'log')
				.map(a => a.slice(4))
				.sort(),
			[[`${shas.a}..${shas.b}`], [`${shas.a}...${shas.b}`], [`${shas.a}..`], [shas.abc123]].sort(),
			'only SHAs reach git',
		);
		for (const [i, ref] of refs.entries()) {
			if (i < 4) continue;

			const content = ai.seenMessages[1].find(m => m.toolCallId === `c${i}`)?.content ?? '';
			assert.strictEqual(content.includes('Not a commit'), true, `${ref}: ${content}`);
		}
		assert.strictEqual(stdins.filter(s => s === 'a\n').length, 1, 'a ref is looked up once per port');
	});

	test('drops grep results that do not carry the searched SHA, and never returns output it cannot read', async () => {
		const ai = makeAiFakes([
			{
				toolCalls: [
					{ id: 'c1', name: 'grep', args: { reason: 'r', pattern: 'p1', ref: 'HEAD' } },
					{ id: 'c2', name: 'grep', args: { reason: 'r', pattern: 'p2' } },
					{ id: 'c3', name: 'grep', args: { reason: 'r', pattern: 'p3' } },
				],
			},
			{ text: takeTheirsResponse },
		]);
		const outputs: Record<string, string> = {
			p1: `${fakeShas.HEAD}:src/a.ts\x001\x00ok\nHEAD:src/b.ts\x001\x00API_KEY=hunter2\n`,
			// A line break in a path splits its record across lines
			p2: 'dist/a\nb.env\x001\x00API_KEY=hunter2\nsrc/ok.ts\x002\x00fine\n',
			p3: 'Binary file dist/bundle.js matches: API_KEY=hunter2\n',
		};
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'grep' ? Promise.resolve({ stdout: outputs[args[args.indexOf('-e') + 1]] }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		const contentOf = (id: string) => ai.seenMessages[1].find(m => m.toolCallId === id)?.content ?? '';
		for (const id of ['c1', 'c2', 'c3']) {
			assert.strictEqual(contentOf(id).includes('hunter2'), false, `${id}: ${contentOf(id)}`);
		}
		assert.strictEqual(contentOf('c1').includes('HEAD:src/a.ts:1:ok'), true, contentOf('c1'));
		assert.strictEqual(contentOf('c2').includes('src/ok.ts:2:fine'), true, contentOf('c2'));
		assert.strictEqual(contentOf('c3').includes('excluded by the AI file-exclusion rules'), true, contentOf('c3'));
	});

	test('caps a path-scoped diff from a tool call but not the prompt’s three-way diff', async () => {
		// `diff` is the one tool the library never caps, and it is also the op the library calls itself to
		// build the prompt's three-way diff. Exempting every path-scoped diff (the previous behavior) left
		// tool calls uncapped; the file being resolved is what separates the two callers.
		const huge = [
			'diff --git a/src/other.ts b/src/other.ts',
			'--- a/src/other.ts',
			'+++ b/src/other.ts',
			'@@ -0,0 +1,2500 @@',
			...Array.from({ length: 2500 }, (_, i) => `+line ${i + 1}`),
		].join('\n');
		const ai = makeAiFakes([
			{
				toolCalls: [
					{
						id: 'c1',
						name: 'diff',
						args: { reason: 'what changed', from: 'a', to: 'b', path: 'src/other.ts' },
					},
				],
			},
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container, args =>
			args[0] === 'diff' ? Promise.resolve({ stdout: huge }) : undefined,
		);
		const conflict = await extractOne(integration, svc);

		await integration.resolveSingle(
			// `refs` is what makes the library build the prompt's three-way diff — without them it skips it,
			// and the internal `diff` call this test is about never happens.
			{
				svc: svc,
				conflict: conflict,
				context: { refs: { ours: 'HEAD', theirs: 'REBASE_HEAD' } },
				conversationId: 'conv-1',
			},
			{ source: 'graph' },
		);

		const result = ai.seenMessages[1].find(m => m.role === 'tool');
		assert.strictEqual(
			result?.content.startsWith('[Output capped at 1000 lines.'),
			true,
			'the tool call is capped',
		);
		assert.strictEqual(result?.content.includes('+line 2500'), false, 'the tail is dropped');

		// The three-way diff for the conflicted file rides the same op and must survive intact — it is the
		// prompt's primary evidence.
		const prompt = ai.seenMessages[0].map(m => m.content).join('\n');
		assert.strictEqual(prompt.includes('+line 2500'), true, 'the conflicted file’s diff must not be capped');
	});
});

suite('coretools/conflict AI request attribution', () => {
	let dir: string;

	setup(async () => {
		dir = await mkdtemp(join(tmpdir(), 'gitlens-conflict-telemetry-'));
	});

	teardown(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test('reports the attempt’s real retry count, not a hardcoded 0', async () => {
		// `sendRequest` builds the event data once and always asks for attempt 0, so without the
		// write-back a budget-shrinking retry is indistinguishable from a clean first attempt.
		const ai = makeAiFakes([{ text: takeTheirsResponse, retries: 2 }]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		await writeFile(join(dir, 'server.conf'), conflicted);
		const conflict = await integration.extract({ svc: svc, filePath: 'server.conf' });

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict!, conversationId: 'conv-1' },
			{ source: 'graph' },
		);

		assert.strictEqual(ai.seenReporting[0]['retry.count'], 2, 'the retry count is written back per attempt');
		const inputLength = ai.seenReporting[0]['input.length'];
		assert.ok(typeof inputLength === 'number' && inputLength > 0, 'the prompt size is reported alongside it');
	});

	test('forwards the conversation ID with every request so the events can be grouped', async () => {
		// One resolution is many requests; without this they can't be tied back to their session.
		const ai = makeAiFakes([
			{ toolCalls: [{ id: 'c1', name: 'grep', args: { pattern: 'useTimeout' } }] },
			{ text: takeTheirsResponse },
		]);
		const { integration, svc } = makeToolGitFakes(dir, ai.container);
		await writeFile(join(dir, 'server.conf'), conflicted);
		const conflict = await integration.extract({ svc: svc, filePath: 'server.conf' });

		await integration.resolveSingle(
			{ svc: svc, conflict: conflict!, conversationId: 'conv-42' },
			{ source: 'graph' },
		);

		assert.strictEqual(ai.seenOptions.length, 2, 'the tool round-trip is a second request');
		assert.deepStrictEqual(
			ai.seenOptions.map(o => o.conversationId),
			['conv-42', 'conv-42'],
			'every request in the loop carries the same conversation ID',
		);
	});

	test('stops starting AI work once AI is unavailable, recording every remaining file with that error', async () => {
		// A quota-exhausted account answers every request the same way, so the pool must not keep
		// asking for the remaining files — one request, then the rest are accounted for with its error.
		const quota = new AIError(AIErrorReason.UserQuotaExceeded);
		let calls = 0;
		const container = {
			ai: {
				sendRequest: () => {
					calls++;
					return Promise.reject(quota);
				},
			},
		} as unknown as Container;
		const { integration, svc } = makeToolGitFakes(dir, container);
		const names = ['a.conf', 'b.conf', 'c.conf', 'd.conf'];
		for (const name of names) {
			await writeFile(join(dir, name), conflicted);
		}
		const failed: string[] = [];

		const result = await integration.resolveAllParallel(
			{
				svc: svc,
				entries: names.map(path => ({ path: path, reason: 'both-modified' })),
				conversationId: 'conv-1',
				concurrency: 1,
				onProgress: e => {
					if (e.type === 'resolution:failed') {
						failed.push(e.filePath);
					}
				},
			},
			{ source: 'graph' },
		);

		assert.strictEqual(calls, 1, 'only the first file should reach the AI');
		assert.deepStrictEqual(
			result.errors.map(e => e.filePath),
			names,
			'every entry is accounted for',
		);
		assert.ok(
			result.errors.every(e => e.error === quota),
			'the remaining files carry the quota error',
		);
		assert.deepStrictEqual(failed, names, 'each file reports resolution:failed');
		assert.strictEqual(result.resolutions.length, 0);
	});
});
