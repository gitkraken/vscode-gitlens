// KEEP: titles, counts and masked skip reasons only — never error text or output, which can carry account data (signed-in job)
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const issuePattern = /#\d+/;
const maxListed = 50;
const maxReasonLength = 120;

/**
 * @typedef {{ type: string; description?: string }} Annotation
 * @typedef {{ status: string }} ReportResult
 * @typedef {{
 *   projectName: string;
 *   expectedStatus: string;
 *   status: string;
 *   annotations?: Annotation[];
 *   results?: ReportResult[];
 * }} ReportTest
 * @typedef {{ title: string; file: string; line?: number; tests: ReportTest[] }} ReportSpec
 * @typedef {{ title: string; file?: string; specs?: ReportSpec[]; suites?: ReportSuite[] }} ReportSuite
 * @typedef {{ suites?: ReportSuite[]; errors?: unknown[]; stats?: { startTime?: string } }} Report
 * @typedef {{ key: string; project: string; annotations: Annotation[]; note?: string }} Entry
 * @typedef {{
 *   passed: number;
 *   failed: Entry[];
 *   flaky: Entry[];
 *   known: Entry[];
 *   knownFixed: Entry[];
 *   notRun: Entry[];
 *   skipped: Entry[];
 *   errors: number;
 *   startTime: string | undefined;
 * }} Summary
 */

/**
 * @param {Report} report
 * @returns {Summary}
 */
export function summarize(report) {
	/** @type {Summary} */
	const summary = {
		passed: 0,
		failed: [],
		flaky: [],
		known: [],
		knownFixed: [],
		notRun: [],
		skipped: [],
		errors: report.errors?.length ?? 0,
		startTime: report.stats?.startTime,
	};

	/**
	 * @param {ReportSuite} suite
	 * @param {string[]} titles
	 */
	function walk(suite, titles) {
		const scope = suite.file != null && suite.title === suite.file ? titles : [...titles, suite.title];
		for (const spec of suite.specs ?? []) {
			const key = [spec.file, ...scope.filter(Boolean), spec.title].join(' > ');
			for (const test of spec.tests) {
				classify(summary, { key: key, project: test.projectName, annotations: test.annotations ?? [] }, test);
			}
		}

		for (const child of suite.suites ?? []) {
			walk(child, scope);
		}
	}

	for (const suite of report.suites ?? []) {
		walk(suite, []);
	}

	return summary;
}

/**
 * @param {Summary} summary
 * @param {Entry} entry
 * @param {ReportTest} test
 */
function classify(summary, entry, test) {
	const pinned = test.expectedStatus === 'failed';
	switch (test.status) {
		case 'skipped':
			// KEEP: a test skipped without being marked skipped never ran (serial group failed, interrupted, max-failures)
			(test.expectedStatus === 'skipped' ? summary.skipped : summary.notRun).push(entry);
			return;
		case 'flaky':
			if (pinned) {
				// KEEP: for a pinned test "flaky" means the bug reproduced on some attempts only — not a flaky test
				summary.known.push({
					...entry,
					note: (test.results ?? []).some(r => r.status === 'passed')
						? 'passed on some attempts'
						: 'timed out or crashed on some attempts',
				});
			} else {
				summary.flaky.push(entry);
			}
			return;
		case 'unexpected':
			// KEEP: a pinned test that timed out or crashed is still broken — only a passing run means the bug is gone
			if (pinned && (test.results ?? []).some(r => r.status === 'passed')) {
				summary.knownFixed.push(entry);
			} else {
				summary.failed.push(entry);
			}
			return;
		default:
			if (pinned) {
				summary.known.push(entry);
			} else {
				summary.passed++;
			}
	}
}

/**
 * @param {Annotation[]} annotations
 * @returns {string}
 */
export function skipReason(annotations) {
	const annotation = annotations.find(a => a.type === 'skip' || a.type === 'fixme');
	const text = annotation?.description?.trim();
	if (!text) return annotation?.type === 'fixme' ? 'fixme (no reason given)' : 'no reason given';

	const normalized = text
		.split(' — ')[0]
		.replace(/"[^"]*"/g, '"…"')
		.replace(/`[^`]*`/g, '`…`')
		// KEEP: a path may hold spaces (`C:\Users\Jane Doe\…`) — a following word that reaches a separator continues it
		.replace(/(?<=^|[\s"'(])(?:[A-Za-z]:[\\/]|\.{0,2}\/)[^\s,;)]*(?: [^\s,;)\\/]+[\\/][^\s,;)]*)*/g, '<path>')
		.replace(/\s+/g, ' ')
		.trim();
	return normalized.length > maxReasonLength ? `${normalized.slice(0, maxReasonLength - 1)}…` : normalized;
}

/**
 * @param {Entry} entry
 * @returns {string}
 */
function issueOf(entry) {
	const annotation = entry.annotations.find(a => a.type === 'fail');
	const issue = annotation?.description?.match(issuePattern)?.[0] ?? 'no issue number';
	return entry.note ? `${issue}, ${entry.note}` : issue;
}

/**
 * @param {Entry[]} entries
 * @param {boolean} withProject
 * @param {(entry: Entry) => string} [suffix]
 * @returns {string[]}
 */
function labels(entries, withProject, suffix) {
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const entry of entries) {
		const label = `${entry.key}${withProject ? ` [${entry.project}]` : ''}${suffix ? ` — ${suffix(entry)}` : ''}`;
		counts.set(label, (counts.get(label) ?? 0) + 1);
	}

	return Array.from(counts, ([label, count]) => (count > 1 ? `${label} (×${count})` : label));
}

/**
 * @param {Summary} summary
 * @param {string} heading
 */
export function toJson(summary, heading) {
	const all = [
		...summary.failed,
		...summary.flaky,
		...summary.known,
		...summary.knownFixed,
		...summary.notRun,
		...summary.skipped,
	];
	const withProject = new Set(all.map(e => e.project)).size > 1;
	/** @type {Record<string, number>} */
	const skippedByReason = {};
	for (const entry of summary.skipped) {
		const reason = skipReason(entry.annotations);
		skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
	}

	return {
		heading: heading,
		startTime: summary.startTime,
		ok: summary.failed.length + summary.knownFixed.length + summary.notRun.length + summary.errors === 0,
		counts: {
			total: summary.passed + all.length,
			passed: summary.passed,
			failed: summary.failed.length + summary.knownFixed.length,
			flaky: summary.flaky.length,
			known: summary.known.length,
			notRun: summary.notRun.length,
			skipped: summary.skipped.length,
			errors: summary.errors,
		},
		failed: labels(summary.failed, withProject),
		knownFixed: labels(summary.knownFixed, withProject, issueOf),
		flaky: labels(summary.flaky, withProject),
		known: labels(summary.known, withProject, issueOf),
		notRun: labels(summary.notRun, withProject),
		skippedByReason: skippedByReason,
	};
}

/**
 * @param {ReturnType<typeof toJson>} result
 * @returns {string}
 */
export function toMarkdown(result) {
	const { counts } = result;
	const lines = [`### ${result.ok ? '✅' : '❌'} ${escapeMarkdown(result.heading)}`, ''];
	if (result.startTime) {
		lines.push(`Run started ${result.startTime}`, '');
	}

	lines.push(
		'| Total | Passed | Failed | Flaky | Known bugs | Did not run | Skipped |',
		'| ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
		`| ${counts.total} | ${counts.passed} | ${counts.failed} | ${counts.flaky} | ${counts.known} | ${counts.notRun} | ${counts.skipped} |`,
		'',
	);

	if (counts.errors > 0) {
		lines.push(`**${counts.errors} error(s) outside any test** (config, setup or worker) — see the job log.`, '');
	}

	section(lines, 'Failed', result.failed);
	section(
		lines,
		'Known bug no longer reproduces (the `test.fail` passed — check the issue and remove the pin)',
		result.knownFixed,
	);
	section(lines, 'Flaky (passed on retry)', result.flaky);
	section(lines, 'Known bugs (`test.fail`)', result.known);
	section(lines, 'Did not run (serial group stopped, interrupted or max failures)', result.notRun);

	const reasons = Object.entries(result.skippedByReason).sort((a, b) => b[1] - a[1]);
	if (reasons.length > 0) {
		lines.push('<details><summary>Skipped by reason</summary>', '', '| Tests | Reason |', '| ---: | --- |');
		for (const [reason, count] of reasons) {
			lines.push(`| ${count} | ${escapeMarkdown(reason)} |`);
		}

		lines.push('', '</details>', '');
	}

	return `${lines.join('\n')}\n`;
}

/**
 * @param {string[]} lines
 * @param {string} title
 * @param {string[]} items
 */
function section(lines, title, items) {
	if (items.length === 0) return;

	lines.push(`**${title}: ${items.length}**`, '');
	for (const item of items.slice(0, maxListed)) {
		lines.push(`- ${escapeMarkdown(item)}`);
	}

	if (items.length > maxListed) {
		lines.push(`- … and ${items.length - maxListed} more (see the report artifact)`);
	}

	lines.push('');
}

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeMarkdown(text) {
	return text
		.replace(/\r?\n/g, ' ')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/[\\`*_[\]|]/g, '\\$&');
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 */
function main(argv, env) {
	const [reportPath, heading = 'E2E results'] = argv;
	let markdown;
	try {
		/** @type {Report} */
		const report = JSON.parse(readFileSync(reportPath, 'utf8'));
		const result = toJson(summarize(report), heading);
		markdown = toMarkdown(result);
		try {
			writeFileSync(
				path.join(path.dirname(reportPath), 'summary.json'),
				`${JSON.stringify(result, undefined, '\t')}\n`,
			);
		} catch (ex) {
			markdown += `\nCould not write \`summary.json\` (${ex instanceof Error ? ex.name : 'error'}).\n`;
		}
	} catch (ex) {
		markdown = `### ⚠️ ${escapeMarkdown(heading)}\n\nNo readable Playwright JSON report at \`${reportPath}\` (${ex instanceof Error ? ex.name : 'error'}) — see the job log.\n`;
	}

	if (env.GITHUB_STEP_SUMMARY) {
		appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
	} else {
		process.stdout.write(markdown);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	main(process.argv.slice(2), process.env);
}
