import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { escapeMarkdown, skipReason, summarize, toJson, toMarkdown } from '../e2eSummary.mjs';

const script = resolve(import.meta.dirname, '../e2eSummary.mjs');

/**
 * @param {string} title
 * @param {Partial<{
 *   status: string;
 *   expectedStatus: string;
 *   annotations: { type: string; description?: string }[];
 *   results: { status: string }[];
 *   projectName: string;
 * }>} [test]
 */
function spec(title, test = {}) {
	return {
		title: title,
		file: 'graph.test.ts',
		line: 1,
		tests: [
			{
				projectName: test.projectName ?? 'vscode',
				expectedStatus: test.expectedStatus ?? 'passed',
				status: test.status ?? 'expected',
				annotations: test.annotations ?? [],
				results: test.results ?? [{ status: 'passed' }],
			},
		],
	};
}

const ipcReason = (/** @type {string} */ dir) =>
	`no IPC discovery file for workspace "${dir}/ws" in ${dir}/gitlens — the directory does not exist`;

const report = {
	suites: [
		{
			title: 'graph.test.ts',
			file: 'graph.test.ts',
			specs: [spec('opens')],
			suites: [
				{
					title: 'Commit Graph',
					file: 'graph.test.ts',
					specs: [
						spec('selects a row'),
						spec('pins a branch', { status: 'flaky' }),
						spec('scrolls', { status: 'unexpected', results: [{ status: 'failed' }] }),
						spec('keeps the WIP row', {
							expectedStatus: 'failed',
							annotations: [{ type: 'fail', description: 'The WIP row disappears — #6256' }],
							results: [{ status: 'failed' }],
						}),
						spec('shows headers', {
							expectedStatus: 'failed',
							status: 'unexpected',
							annotations: [{ type: 'fail', description: 'No lenses — #6253' }],
						}),
						spec('pinned but timed out', {
							expectedStatus: 'failed',
							status: 'unexpected',
							annotations: [{ type: 'fail', description: 'Broken — #6000' }],
							results: [{ status: 'timedOut' }, { status: 'timedOut' }, { status: 'timedOut' }],
						}),
						spec('pinned without an issue', { expectedStatus: 'failed', results: [{ status: 'failed' }] }),
						spec('needs IPC', {
							status: 'skipped',
							expectedStatus: 'skipped',
							annotations: [{ type: 'skip', description: ipcReason('/tmp/a1') }],
						}),
						spec('needs IPC again', {
							status: 'skipped',
							expectedStatus: 'skipped',
							annotations: [{ type: 'skip', description: ipcReason('/tmp/b2') }],
						}),
						spec('bare skip', {
							status: 'skipped',
							expectedStatus: 'skipped',
							annotations: [{ type: 'skip' }],
						}),
						spec('serial sibling', { status: 'skipped', results: [{ status: 'skipped' }] }),
					],
				},
			],
		},
	],
	errors: [],
};

test('sorts every outcome into its group, keyed by file > describe > title', () => {
	const summary = summarize(report);

	assert.equal(summary.passed, 2, 'opens, selects a row');
	assert.deepEqual(
		summary.failed.map(e => e.key),
		['graph.test.ts > Commit Graph > scrolls', 'graph.test.ts > Commit Graph > pinned but timed out'],
		'a pinned test that timed out is a failure, not a fixed bug',
	);
	assert.deepEqual(
		summary.flaky.map(e => e.key),
		['graph.test.ts > Commit Graph > pins a branch'],
	);
	assert.deepEqual(
		summary.known.map(e => e.key),
		['graph.test.ts > Commit Graph > keeps the WIP row', 'graph.test.ts > Commit Graph > pinned without an issue'],
	);
	assert.deepEqual(
		summary.knownFixed.map(e => e.key),
		['graph.test.ts > Commit Graph > shows headers'],
	);
	assert.deepEqual(
		summary.notRun.map(e => e.key),
		['graph.test.ts > Commit Graph > serial sibling'],
		'a test that never ran is not a skip',
	);
	assert.equal(summary.skipped.length, 3);
});

test('normalizes skip reasons so machine paths and quoted values neither leak nor split groups', () => {
	assert.equal(
		skipReason([{ type: 'skip', description: ipcReason('/tmp/a1') }]),
		'no IPC discovery file for workspace "…" in <path>',
	);
	assert.equal(
		skipReason([{ type: 'skip', description: 'missing C:\\Users\\qa\\AppData\\Local\\Temp\\x.json, retry' }]),
		'missing <path>, retry',
	);
	assert.equal(skipReason([{ type: 'skip', description: 'x'.repeat(200) }]).length, 120);
	assert.equal(
		skipReason([{ type: 'skip', description: 'Not on Cursor/Windsurf and/or before 12/09' }]),
		'Not on Cursor/Windsurf and/or before 12/09',
	);
	assert.equal(
		skipReason([{ type: 'skip', description: 'see https://github.com/x/y' }]),
		'see https://github.com/x/y',
	);
	assert.equal(skipReason([{ type: 'skip', description: 'no ./out/x.json' }]), 'no <path>');
	assert.equal(
		skipReason([
			{
				type: 'skip',
				description:
					'no IPC discovery file in C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\gitlens (resolves to /private/var/My Folder/gitlens)',
			},
		]),
		'no IPC discovery file in <path> (resolves to <path>)',
	);
	assert.equal(skipReason([{ type: 'fixme' }]), 'fixme (no reason given)');
	assert.equal(skipReason([]), 'no reason given');
});

test('renders totals, lists and skip reasons, and marks a run with failures', () => {
	const result = toJson(summarize(report), 'E2E (VS Code)');
	const markdown = toMarkdown(result);

	assert.equal(result.ok, false);
	assert.deepEqual(result.counts, {
		total: 12,
		passed: 2,
		failed: 3,
		flaky: 1,
		known: 2,
		notRun: 1,
		skipped: 3,
		errors: 0,
	});
	assert.match(markdown, /^### ❌ E2E \(VS Code\)/);
	assert.match(markdown, /\| 12 \| 2 \| 3 \| 1 \| 2 \| 1 \| 3 \|/);
	assert.match(
		markdown,
		/\*\*Flaky \(passed on retry\): 1\*\*\n\n- graph\.test\.ts &gt; Commit Graph &gt; pins a branch/,
	);
	assert.match(markdown, /keeps the WIP row — #6256/);
	assert.match(markdown, /pinned without an issue — no issue number/);
	assert.match(markdown, /no longer reproduces[\s\S]*shows headers — #6253/);
	assert.match(markdown, /\| 2 \| no IPC discovery file for workspace "…" in &lt;path&gt; \|/);
	assert.doesNotMatch(markdown, /\/tmp\//);
	assert.match(markdown, /\| 1 \| no reason given \|/);
});

test('a pinned test that passed on some attempts is a known bug, not a flaky test', () => {
	const intermittent = {
		suites: [
			{
				title: 'a.test.ts',
				file: 'a.test.ts',
				specs: [
					spec('sometimes broken', {
						expectedStatus: 'failed',
						status: 'flaky',
						annotations: [{ type: 'fail', description: 'Broken — #6256' }],
						results: [{ status: 'passed' }, { status: 'failed' }],
					}),
				],
			},
		],
	};
	const result = toJson(summarize(intermittent), 'E2E');
	assert.deepEqual(result.flaky, []);
	assert.deepEqual(result.known, ['graph.test.ts > sometimes broken — #6256, passed on some attempts']);
});

test('a pinned test that timed out once and then failed as expected is not reported as passing', () => {
	const timedOutThenFailed = {
		suites: [
			{
				title: 'a.test.ts',
				file: 'a.test.ts',
				specs: [
					spec('times out first', {
						expectedStatus: 'failed',
						status: 'flaky',
						annotations: [{ type: 'fail', description: 'Broken — #6256' }],
						results: [{ status: 'timedOut' }, { status: 'failed' }],
					}),
				],
			},
		],
	};
	assert.deepEqual(toJson(summarize(timedOutThenFailed), 'E2E').known, [
		'graph.test.ts > times out first — #6256, timed out or crashed on some attempts',
	]);
});

test('escapes Markdown and HTML in titles, and shows when the run started', () => {
	assert.equal(
		escapeMarkdown('renders <gl-graph> __init__ *x* `y` [z] a|b'),
		'renders &lt;gl-graph&gt; \\_\\_init\\_\\_ \\*x\\* \\`y\\` \\[z\\] a\\|b',
	);
	const markdown = toMarkdown(
		toJson(
			summarize({
				stats: { startTime: '2026-12-09T10:00:00.000Z' },
				suites: [{ title: 'a', file: 'a', specs: [spec('ok')] }],
			}),
			'E2E',
		),
	);
	assert.match(markdown, /Run started 2026-12-09T10:00:00\.000Z/);
});

test('counts repeats of the same test once per label, and names the project only when there are several', () => {
	const repeated = {
		suites: [
			{
				title: 'a.test.ts',
				file: 'a.test.ts',
				specs: [
					spec('flaky', { status: 'flaky' }),
					spec('flaky', { status: 'flaky' }),
					spec('flaky', { status: 'flaky', projectName: 'windsurf' }),
				],
			},
		],
	};
	assert.deepEqual(toJson(summarize(repeated), 'E2E').flaky, [
		'graph.test.ts > flaky [vscode] (×2)',
		'graph.test.ts > flaky [windsurf]',
	]);
});

test('a run with nothing failed is marked green; an error outside tests is not', () => {
	const green = { suites: [{ title: 'a.test.ts', file: 'a.test.ts', specs: [spec('ok')] }] };
	assert.match(toMarkdown(toJson(summarize(green), 'E2E')), /^### ✅ E2E/);

	const setupError = { ...green, errors: [{ message: 'globalSetup failed' }] };
	const markdown = toMarkdown(toJson(summarize(setupError), 'E2E'));
	assert.match(markdown, /^### ❌ E2E/);
	assert.match(markdown, /1 error\(s\) outside any test/);
	assert.doesNotMatch(markdown, /globalSetup failed/, 'error text is never printed');
});

test('writes summary.json next to the report, appends to GITHUB_STEP_SUMMARY, and survives a missing report', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'e2e-summary-'));
	try {
		const summaryFile = join(dir, 'summary.md');
		const reportFile = join(dir, 'results.json');
		await writeFile(reportFile, JSON.stringify(report));

		const env = { ...process.env, GITHUB_STEP_SUMMARY: summaryFile };
		const ok = spawnSync(process.execPath, [script, reportFile, 'E2E (VS Code)'], { env: env });
		assert.equal(ok.status, 0);
		const missing = spawnSync(process.execPath, [script, join(dir, 'none.json'), 'E2E (Windsurf)'], { env: env });
		assert.equal(missing.status, 0);

		const written = await readFile(summaryFile, 'utf8');
		assert.match(written, /### ❌ E2E \(VS Code\)/);
		assert.match(written, /### ⚠️ E2E \(Windsurf\)\n\nNo readable Playwright JSON report/);

		const json = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
		assert.equal(json.heading, 'E2E (VS Code)');
		assert.equal(json.counts.flaky, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
