// KEEP: send test names, durations, outcomes and masked skip reasons only — never error text, output or attachments
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { escapeMarkdown, skipReason } from './e2eSummary.mjs';

const defaultTimeoutMs = 4 * 60 * 1000;
const issuePattern = /#\d+/;
const reportDirPattern = /^(?<editor>.+)-(?<os>[A-Za-z]+)-(?<attempt>\d+)$/;
const requiredSettings = [
	'TESTQUALITY_API_KEY',
	'TESTQUALITY_API_BASE_URL',
	'TESTQUALITY_PROJECT_ID',
	'TESTQUALITY_PLAN_ID_E2E',
	'TESTQUALITY_FOLDER_ID_E2E',
];
const siteOrganization = 'gitkraken';

/**
 * @typedef {'passed' | 'failed' | 'skipped' | 'notRun'} Outcome
 * @typedef {{
 *   file: string;
 *   name: string;
 *   time: number;
 *   outcome: Outcome;
 *   reason?: string;
 *   issue?: string;
 *   flaky?: boolean;
 *   knownFixed?: boolean;
 * }} TestCase
 * @typedef {{ flaky?: string[]; knownFixed?: string[] }} E2ESummary
 * @typedef {{ dir: string; editor: string; os: string; attempt: number }} ReportSource
 * @typedef {{ kind: 'sent' | 'rejected' | 'unknown'; detail: string; runId?: string; warnings?: boolean }} SendResult
 */

export class ReportError extends Error {}

/**
 * @param {string} text
 * @returns {string}
 */
function decodeXml(text) {
	/** @type {Record<string, string>} */
	const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
	return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) => {
		if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
		if (decimal) return String.fromCodePoint(Number(decimal));

		return named[name] ?? all;
	});
}

/**
 * @param {string} text
 * @returns {string}
 */
function encodeXml(text) {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/\r/g, '&#13;')
		.replace(/\n/g, '&#10;')
		.replace(/\t/g, '&#9;');
}

/**
 * @param {string} xml
 * @returns {Generator<{ kind: 'open' | 'close'; name: string; attributes: Record<string, string>; empty: boolean }>}
 */
function* tags(xml) {
	const token =
		/<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?<slash>\/?)(?<name>[\w-]+)(?<attributes>(?:\s+[\w:-]+="[^"<]*")*)\s*(?<empty>\/?)>|[^<]+/y;
	while (token.lastIndex < xml.length) {
		const match = token.exec(xml);
		if (match == null) throw new ReportError('the JUnit report is not well-formed XML');

		const { slash, name, attributes, empty } = match.groups ?? {};
		if (name == null) continue;

		/** @type {Record<string, string>} */
		const values = {};
		for (const [, key, value] of attributes.matchAll(/([\w:-]+)="([^"]*)"/g)) {
			values[key] = decodeXml(value);
		}

		yield { kind: slash ? 'close' : 'open', name: name, attributes: values, empty: Boolean(empty) };
	}
}

/**
 * @param {string} text
 * @returns {string}
 */
export function cleanReason(text) {
	const masked = text
		.replace(/([a-z][\w+.-]*:\/\/)[^\s/]+@/gi, '$1<redacted>@')
		.replace(/([\w-]*(?:token|password|passwd|secret|api[_-]?key)[\w-]*=)[^\s&,;)\]}"'`]+/gi, '$1<redacted>')
		.replace(/\b(Bearer\s+)(?=\S*[\d._~+/=-])[^\s,;)\]}"'`]+/gi, '$1<redacted>')
		.replace(
			/(?:\b[A-Za-z]:|(?<![\w.]))[\\/](?:Users|home)[\\/][^\s\\/,;)\]}"'`]+(?: \p{Lu}[^\s\\/,;)\]}"'`]*)*/gu,
			'/profile',
		)
		.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
		.replace(
			/\b(?:gh[a-z]_|github_pat_|glpat-|xox[a-z]-|sk-|eyJ|AKIA|ASIA|AT(?:ATT|CTT|BB)|lin_(?:api|oauth)_)[\w.-]+/g,
			'<redacted>',
		)
		.replace(/[\w-]{32,}/g, '<redacted>');
	return skipReason([{ type: 'skip', description: masked }]).replace(
		/(?<=^|[\s=[{(:,|<>→"'`])(?:file:\/\/|~[\\/]|\.{1,2}[\\/]|\\\\|[A-Za-z]:[\\/]|\/(?!\/))[^\s,;)\]}"'`]*/g,
		'<path>',
	);
}

/**
 * @param {string} xml
 * @returns {TestCase[]}
 */
export function parseJunit(xml) {
	/** @type {TestCase[]} */
	const cases = [];
	/** @type {{ name: string; time: number; file: string; properties: Map<string, string>; children: Set<string> } | undefined} */
	let current;
	let closed = false;

	for (const tag of tags(xml)) {
		if (tag.kind === 'open' && tag.name === 'testcase') {
			const { name, classname, time } = tag.attributes;
			if (current != null || !name || !classname) {
				throw new ReportError('the JUnit report holds a test without a name or a file');
			}

			current = {
				name: name,
				file: classname.replaceAll('\\', '/'),
				time: Number(time) || 0,
				properties: new Map(),
				children: new Set(),
			};
		} else if (tag.kind === 'open' && current != null) {
			if (tag.name === 'property') {
				current.properties.set(tag.attributes.name, tag.attributes.value ?? '');
			} else {
				current.children.add(tag.name);
			}
		}

		if (tag.name === 'testcase' && (tag.kind === 'close' || tag.empty) && current != null) {
			cases.push(toTestCase(current));
			current = undefined;
		}

		if (tag.name === 'testsuites' && (tag.kind === 'close' || tag.empty)) {
			closed = true;
		}
	}

	if (!closed || current != null) throw new ReportError('the JUnit report is cut short');
	if (cases.length === 0) throw new ReportError('the JUnit report holds no tests');

	assertUniqueKeys(cases);
	return cases;
}

/**
 * @param {{ name: string; time: number; file: string; properties: Map<string, string>; children: Set<string> }} raw
 * @returns {TestCase}
 */
function toTestCase({ name, time, file, properties, children }) {
	const test = { file: file, name: name, time: time };
	if (children.has('skipped')) {
		const reason = properties.get('skip') ?? properties.get('fixme');
		// KEEP: Playwright writes a test that never ran as <skipped> too, only without the skip annotation
		return reason == null
			? { ...test, outcome: 'notRun', reason: 'did not run (serial group stopped, interrupted or max failures)' }
			: { ...test, outcome: 'skipped', reason: cleanReason(reason) };
	}

	const pin = properties.get('fail');
	return {
		...test,
		outcome: children.has('failure') || children.has('error') ? 'failed' : 'passed',
		issue: pin == null ? undefined : (pin.match(issuePattern)?.[0] ?? 'no issue number'),
	};
}

/** @param {TestCase[]} cases */
function assertUniqueKeys(cases) {
	const seen = new Set();
	const repeated = new Set();
	for (const test of cases) {
		const key = `${test.file} › ${test.name}`;
		if (seen.has(key)) {
			repeated.add(key);
		}
		seen.add(key);
	}
	if (repeated.size === 0) return;

	const listed = [...repeated].slice(0, 5).map(key => `"${key}"`);
	throw new ReportError(
		`${repeated.size} test name(s) repeat, so their results would overwrite each other — rename one of each: ${listed.join(', ')}${repeated.size > listed.length ? ', …' : ''}`,
	);
}

/**
 * @param {TestCase[]} cases
 * @param {E2ESummary} summary
 * @returns {{ cases: TestCase[]; unmatched: number }}
 */
export function markFromSummary(cases, summary) {
	const keys = new Set(cases.map(summaryKey));
	const flaky = new Set(summary.flaky ?? []);
	const knownFixed = new Set((summary.knownFixed ?? []).map(label => label.slice(0, label.lastIndexOf(' — '))));
	return {
		cases: cases.map(test => ({
			...test,
			flaky: test.outcome === 'passed' && flaky.has(summaryKey(test)),
			knownFixed: test.outcome === 'failed' && knownFixed.has(summaryKey(test)),
		})),
		unmatched: [...flaky, ...knownFixed].filter(key => !keys.has(key)).length,
	};
}

/**
 * @param {TestCase} test
 * @returns {string}
 */
function summaryKey(test) {
	return `${test.file} > ${test.name.replaceAll(' › ', ' > ')}`;
}

/** @param {TestCase[]} cases */
export function countCases(cases) {
	const count = (/** @type {(test: TestCase) => boolean | undefined} */ predicate) => cases.filter(predicate).length;
	return {
		total: cases.length,
		passed: count(t => t.outcome === 'passed' && !t.flaky && t.issue == null),
		failed: count(t => t.outcome === 'failed'),
		flaky: count(t => t.flaky),
		known: count(t => t.outcome === 'passed' && t.issue != null),
		notRun: count(t => t.outcome === 'notRun'),
		skipped: count(t => t.outcome === 'skipped'),
	};
}

/**
 * @param {TestCase[]} cases
 * @param {string | undefined} runUrl
 * @returns {string}
 */
export function toCleanJunit(cases, runUrl) {
	const totals = (/** @type {TestCase[]} */ tests) => {
		const failures = tests.filter(t => t.outcome === 'failed').length;
		const skipped = tests.filter(t => t.outcome === 'skipped' || t.outcome === 'notRun').length;
		const time = tests.reduce((sum, t) => sum + t.time, 0).toFixed(3);
		return `tests="${tests.length}" failures="${failures}" skipped="${skipped}" errors="0" time="${time}"`;
	};

	const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<testsuites ${totals(cases)}>`];
	for (const file of new Set(cases.map(t => t.file))) {
		const tests = cases.filter(t => t.file === file);
		// SEE: TestQuality turns dots in this name into nested folders (seen with /api/import_xml, 2026-12-23)
		const folder = encodeXml(file.replace(/\.test\.ts$/, ''));
		lines.push(`<testsuite name="${folder}" ${totals(tests)}>`);
		for (const test of tests) {
			lines.push(
				`<testcase name="${encodeXml(test.name)}" classname="${folder}" time="${test.time}">`,
				...details(test, runUrl),
				'</testcase>',
			);
		}

		lines.push('</testsuite>');
	}

	lines.push('</testsuites>', '');
	return lines.join('\n');
}

/**
 * @param {TestCase} test
 * @param {string | undefined} runUrl
 * @returns {string[]}
 */
function details(test, runUrl) {
	const lines = [];
	if (test.flaky) {
		lines.push('<properties><property name="flaky" value="failed, then passed on a retry"/></properties>');
	} else if (test.issue != null && test.outcome === 'passed') {
		lines.push(`<properties><property name="known-bug" value="${encodeXml(test.issue)}"/></properties>`);
	}

	if (test.outcome === 'failed') {
		const text = test.knownFixed ? `Known bug (${test.issue}) no longer reproduces` : 'The test failed in CI';
		lines.push(
			`<failure type="FAILURE" message="${encodeXml(`${text}${runUrl ? `. Details: ${runUrl}` : ''}`)}"/>`,
		);
	} else if (test.reason != null) {
		lines.push(`<skipped message="${encodeXml(test.reason)}"/>`);
	}

	return lines;
}

/**
 * @param {string} root
 * @returns {ReportSource[]}
 */
function listReports(root) {
	if (!existsSync(root)) return [];

	/** @type {ReportSource[]} */
	const sources = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const { editor, os, attempt: tested } = entry.name.match(reportDirPattern)?.groups ?? {};
		if (!entry.isDirectory() || editor == null) continue;

		sources.push({ dir: path.join(root, entry.name), editor: editor, os: os, attempt: Number(tested) });
	}

	return sources.sort(
		(a, b) => a.editor.localeCompare(b.editor) || a.os.localeCompare(b.os) || b.attempt - a.attempt,
	);
}

/**
 * @param {string} root
 * @param {number} attempt
 * @param {number} tested
 * @returns {ReportSource[]}
 */
export function findReports(root, attempt, tested) {
	const sources = listReports(root);

	// KEEP: "Re-run failed jobs" runs only some editors again — sending the others too would duplicate their results
	const latest = sources.filter(s => s.attempt === tested);
	if (tested === attempt || latest.length === 0) return latest;

	return sources.filter((s, i) => s.editor !== sources[i - 1]?.editor || s.os !== sources[i - 1]?.os);
}

/**
 * @param {ReportSource} source
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function runNameOf(source, env) {
	const trigger = env.GITHUB_EVENT_NAME === 'schedule' ? 'nightly' : 'dispatch';
	return `E2E ${source.editor} ${source.os.toLowerCase()} ${trigger} #${env.GITHUB_RUN_NUMBER ?? '0'}.${env.GITHUB_RUN_ATTEMPT ?? '1'} ${env.GITHUB_REF_NAME ?? 'local'}@${(env.GITHUB_SHA ?? 'local').slice(0, 7)}`;
}

/**
 * @param {ReportSource} source
 * @param {NodeJS.ProcessEnv} env
 */
function prepare(source, env) {
	let xml;
	try {
		xml = readFileSync(path.join(source.dir, 'junit.xml'), 'utf8');
	} catch {
		throw new ReportError('its E2E job left no readable JUnit report');
	}

	/** @type {E2ESummary | undefined} */
	let summary;
	try {
		summary = JSON.parse(readFileSync(path.join(source.dir, 'summary.json'), 'utf8'));
	} catch {
		summary = undefined;
	}

	const { cases, unmatched } = markFromSummary(parseJunit(xml), summary ?? {});
	const notes = [];
	if (summary == null) {
		notes.push('no readable summary.json, so flaky tests are sent as plain passes');
	} else if (unmatched > 0) {
		notes.push(`${unmatched} test(s) from summary.json are not in the JUnit report, so they are not marked`);
	}

	const runUrl = env.GITHUB_RUN_ID
		? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${source.attempt}`
		: undefined;
	return {
		runName: runNameOf(source, env),
		counts: Object.entries(countCases(cases))
			.map(([name, count]) => `${name} ${count}`)
			.join(', '),
		xml: toCleanJunit(cases, runUrl),
		notes: notes,
	};
}

/**
 * @param {string} runName
 * @param {string} xml
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<SendResult>}
 */
async function send(runName, xml, env) {
	const projectId = env.TESTQUALITY_PROJECT_ID?.trim() ?? '';
	const planId = env.TESTQUALITY_PLAN_ID_E2E?.trim() ?? '';
	const timeoutMs = Number(env.TESTQUALITY_TIMEOUT_MS) || defaultTimeoutMs;

	const form = new FormData();
	form.append('project_id', projectId);
	form.append('plan_id', planId);
	// SEE: /import_xml, as in @testquality/cli 1.4.1 — /plan/<id>/junit_xml ignores suite_id
	form.append('suite_id', env.TESTQUALITY_FOLDER_ID_E2E?.trim() ?? '');
	form.append('run_name', runName);
	form.append('file', new Blob([xml], { type: 'application/xml' }), 'junit.xml');

	let response;
	let body;
	try {
		response = await fetch(`${env.TESTQUALITY_API_BASE_URL?.trim().replace(/\/+$/, '')}/api/import_xml`, {
			method: 'POST',
			headers: { Accept: 'application/json', Authorization: `Bearer ${env.TESTQUALITY_API_KEY?.trim()}` },
			body: form,
			// KEEP: never follow a redirect with the key and the report
			redirect: 'error',
			signal: AbortSignal.timeout(timeoutMs),
		});
		body = await response.text();
	} catch (ex) {
		// KEEP: only the error's name — fetch puts an invalid header value, the key included, in the message
		const name = ex instanceof Error ? ex.name : 'error';
		return {
			kind: 'unknown',
			detail:
				name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000} s` : `the request broke off (${name})`,
		};
	}

	if (!response.ok) {
		return { kind: response.status < 500 ? 'rejected' : 'unknown', detail: `HTTP ${response.status}` };
	}

	const runId = body.match(/"run_id"\s*:\s*"?(\d+)"?\s*[,}]/)?.[1];
	return runId == null
		? { kind: 'unknown', detail: `HTTP ${response.status} without a run id` }
		: { kind: 'sent', detail: `run ${runId}`, runId: runId, warnings: /"hasWarnings"\s*:\s*true/.test(body) };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | undefined}
 */
function settingsProblem(env) {
	const missing = requiredSettings.filter(name => !env[name]?.trim());
	if (missing.length > 0) return `not set: ${missing.join(', ')}`;

	const url = URL.parse(env.TESTQUALITY_API_BASE_URL?.trim() ?? '');
	const loopback = url?.protocol === 'http:' && url.hostname === '127.0.0.1';
	return url?.protocol === 'https:' || loopback ? undefined : 'TESTQUALITY_API_BASE_URL is not an https URL';
}

/**
 * @param {string} runId
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | undefined}
 */
function siteLink(runId, env) {
	const base = env.TESTQUALITY_WEB_BASE_URL?.trim().replace(/\/+$/, '');
	if (!base || !URL.canParse(base)) return undefined;

	return `${base}/site/${siteOrganization}/project/${env.TESTQUALITY_PROJECT_ID?.trim()}/automation-runs/${runId}`;
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<number>}
 */
async function main(argv, env) {
	const dryRun = argv.includes('--dry-run');
	const root = argv.find(arg => !arg.startsWith('--')) ?? 'out/e2e-testquality';
	let problems = 0;
	/** @type {string[]} */
	const lines = [];

	const note = (/** @type {string} */ icon, /** @type {string} */ text, /** @type {string} */ link = '') => {
		process.stdout.write(`${text}${link ? ` ${link}` : ''}\n`);
		lines.push(`- ${icon} ${escapeMarkdown(text)}${link ? ` — [open](${link})` : ''}`);
	};
	const warn = (/** @type {string} */ text) => {
		problems++;
		lines.push(`- ⚠️ ${escapeMarkdown(text)}`);
		const message = text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
		process.stdout.write(`::warning title=TestQuality::${message}\n`);
	};

	const settings = dryRun ? undefined : settingsProblem(env);
	const attempt = Number(env.GITHUB_RUN_ATTEMPT ?? '1');
	const tested = Number(env.E2E_TESTED_ATTEMPT ?? attempt);
	const reports = settings ? [] : findReports(root, attempt, tested);
	if (settings) {
		warn(`Nothing was sent to TestQuality — ${settings}`);
	} else if (!tested) {
		warn('Nothing was sent to TestQuality — it is unknown which attempt ran the E2E tests');
	} else if (reports.length === 0) {
		warn(`Nothing was sent to TestQuality — attempt ${tested} left no E2E reports`);
	}

	const picked = new Set(reports.map(s => `${s.editor} ${s.os}`));
	const others = reports.length > 0 ? listReports(root).filter(s => !picked.has(`${s.editor} ${s.os}`)) : [];
	for (const editor of new Set(others.map(s => s.editor))) {
		note('➖', `${editor}: no report from this attempt, so its earlier results are not sent again`);
	}

	for (const source of reports) {
		let report;
		try {
			report = prepare(source, env);
		} catch (ex) {
			const reason = ex instanceof ReportError ? ex.message : 'the report could not be read';
			warn(`${source.editor}: not sent — ${reason}`);
			continue;
		}

		for (const text of report.notes) {
			warn(`${source.editor}: ${text}`);
		}

		if (dryRun) {
			process.stdout.write(`Run name: ${report.runName}\nCounts: ${report.counts}\n${report.xml}`);
			continue;
		}

		const result = await send(report.runName, report.xml, env);
		if (result.kind === 'sent') {
			note('✅', `${report.runName}: ${report.counts}`, siteLink(result.runId ?? '', env));
			if (result.warnings) {
				warn(`${report.runName}: TestQuality accepted the report with warnings — compare the counts there`);
			}
		} else if (result.kind === 'rejected') {
			warn(`${report.runName}: not accepted — ${result.detail}`);
		} else {
			warn(
				`${report.runName}: ${result.detail}. The run may still exist: look for this name in TestQuality before sending again`,
			);
		}
	}

	if (env.GITHUB_STEP_SUMMARY && !dryRun) {
		appendFileSync(env.GITHUB_STEP_SUMMARY, `### TestQuality\n\n${lines.join('\n')}\n`);
	}

	return dryRun && problems > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	process.exitCode = await main(process.argv.slice(2), process.env);
}
