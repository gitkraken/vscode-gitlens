import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { parse } from 'yaml';
import { cleanReason, countCases, findReports, markFromSummary, parseJunit, toCleanJunit } from '../e2eTestQuality.mjs';

const script = resolve(import.meta.dirname, '../e2eTestQuality.mjs');
const apiKey = 'stub-key-0123456789';

/**
 * @param {string} name
 * @param {string} [children]
 * @param {string} [file]
 */
function testcase(name, children = '', file = 'graph.test.ts') {
	return `<testcase name="${name}" classname="${file}" time="1.5">\n${children}\n</testcase>`;
}

/** @param {string[]} cases */
function junit(...cases) {
	return `<testsuites id="" name="" tests="${cases.length}">\n<testsuite name="graph.test.ts" timestamp="2026-12-23T10:29:48.993Z" hostname="vscode">\n${cases.join('\n')}\n</testsuite>\n</testsuites>`;
}

const report = junit(
	testcase('Graph › opens &amp; shows &quot;main&quot;'),
	testcase(
		'Graph › pins a branch',
		'<system-out>\n<![CDATA[[[ATTACHMENT|../test-results/graph-retry1/trace.zip]] <testcase name="fake" classname="fake">]]>\n</system-out>',
	),
	testcase(
		'Graph › scrolls',
		'<failure message="graph.test.ts:12:3 scrolls" type="FAILURE">\n<![CDATA[Error: ENOENT /home/runner/work/x for qa@example.com ghp_abcdef0123456789]]>\n</failure>\n<system-err>\n<![CDATA[/home/runner/secret]]>\n</system-err>',
	),
	testcase(
		'Graph › keeps the WIP row',
		'<properties>\n<property name="fail" value="The row at /home/x disappears — #6256">\n</property>\n</properties>',
	),
	testcase(
		'Graph › shows headers',
		'<properties>\n<property name="fail" value="No lenses — #6253">\n</property>\n</properties>\n<failure message="Expected to fail, but passed." type="FAILURE">\n</failure>',
	),
	testcase(
		'Graph › needs IPC',
		'<properties>\n<property name="skip" value="no file in /tmp/gl/x.json for qa@example.com">\n</property>\n</properties>\n<skipped>\n</skipped>',
	),
	testcase('Graph › serial sibling', '<skipped>\n</skipped>'),
);

const summary = {
	flaky: ['graph.test.ts > Graph > pins a branch'],
	knownFixed: ['graph.test.ts > Graph > shows headers — #6253'],
};

/**
 * @param {(root: string) => Promise<void>} run
 * @param {Record<string, string>} [files]
 */
async function withReports(run, files = { 'vscode-Linux-1/junit.xml': report }) {
	const root = await mkdtemp(join(tmpdir(), 'e2e-testquality-'));
	try {
		for (const [file, content] of Object.entries(files)) {
			await mkdir(join(root, file, '..'), { recursive: true });
			await writeFile(join(root, file), content);
		}
		await run(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

/**
 * @param {string} root
 * @param {Record<string, string | undefined>} env
 * @param {string[]} [args]
 * @returns {Promise<{ code: number | null; output: string; page: string }>}
 */
async function run(root, env, args = []) {
	const page = join(root, 'step-summary.md');
	const child = spawn(process.execPath, [script, root, ...args], {
		env: {
			PATH: process.env.PATH,
			SystemRoot: process.env.SystemRoot,
			GITHUB_STEP_SUMMARY: page,
			GITHUB_SERVER_URL: 'https://github.com',
			GITHUB_REPOSITORY: 'gitkraken/vscode-gitlens',
			GITHUB_RUN_ID: '77',
			GITHUB_RUN_NUMBER: '4000',
			GITHUB_RUN_ATTEMPT: '1',
			GITHUB_EVENT_NAME: 'schedule',
			GITHUB_REF_NAME: 'main',
			GITHUB_SHA: '347a671419a7d6119d5174929195318fe61369c4',
			...env,
		},
	});
	let output = '';
	child.stdout.on('data', chunk => (output += chunk));
	child.stderr.on('data', chunk => (output += chunk));
	const code = await new Promise(done => child.on('close', done));
	return { code: code, output: output, page: await readFile(page, 'utf8').catch(() => '') };
}

/**
 * @param {import('node:http').RequestListener} answer
 * @param {(env: Record<string, string>, requests: { url?: string; authorization?: string; body: string }[]) => Promise<void>} use
 */
async function withServer(answer, use) {
	/** @type {{ url?: string; authorization?: string; body: string }[]} */
	const requests = [];
	const server = createServer((request, response) => {
		let body = '';
		request.on('data', chunk => (body += chunk));
		request.on('end', () => {
			requests.push({ url: request.url, authorization: request.headers.authorization, body: body });
			answer(request, response);
		});
	});
	await new Promise(done => server.listen(0, '127.0.0.1', () => done(undefined)));
	const address = server.address();
	assert.ok(address != null && typeof address === 'object');
	try {
		await use(
			{
				TESTQUALITY_API_KEY: apiKey,
				TESTQUALITY_API_BASE_URL: `http://127.0.0.1:${address.port}/`,
				TESTQUALITY_WEB_BASE_URL: 'https://web.example',
				TESTQUALITY_PROJECT_ID: '11',
				TESTQUALITY_PLAN_ID_E2E: '22',
				TESTQUALITY_FOLDER_ID_E2E: '33',
			},
			requests,
		);
	} finally {
		server.closeAllConnections();
		await new Promise(done => server.close(done));
	}
}

test('reads outcomes from the JUnit report, and a test that never ran is not a skip', () => {
	assert.deepEqual(countCases(markFromSummary(parseJunit(report), summary).cases), {
		total: 7,
		passed: 1,
		failed: 2,
		flaky: 1,
		known: 1,
		notRun: 1,
		skipped: 1,
	});
});

test('the clean report keeps names and outcomes and drops error text, output, paths and account data', () => {
	const { cases, unmatched } = markFromSummary(parseJunit(report), summary);
	const xml = toCleanJunit(cases, 'https://github.com/o/r/actions/runs/77');

	assert.equal(unmatched, 0);
	assert.doesNotMatch(
		xml,
		/ENOENT|\/home|\/tmp|@example|ghp_|ATTACHMENT|system-|CDATA|hostname|graph\.test\.ts:12|fake/,
	);
	assert.match(xml, /name="Graph › opens &amp; shows &quot;main&quot;" classname="graph" time="1\.5"/);
	assert.match(
		xml,
		/scrolls"[^>]*>\n<failure type="FAILURE" message="The test failed in CI\. Details: https:\/\/github\.com\/o\/r\/actions\/runs\/77"\/>/,
	);
	assert.match(xml, /pins a branch"[^>]*>\n<properties><property name="flaky"/);
	assert.match(xml, /keeps the WIP row"[^>]*>\n<properties><property name="known-bug" value="#6256"\/>/);
	assert.match(
		xml,
		/shows headers"[^>]*>\n<failure type="FAILURE" message="Known bug \(#6253\) no longer reproduces/,
	);
	assert.match(xml, /needs IPC"[^>]*>\n<skipped message="no file in &lt;path&gt; for &lt;email&gt;"\/>/);
	assert.match(xml, /serial sibling"[^>]*>\n<skipped message="did not run/);
	assert.match(xml, /<testsuites tests="7" failures="2" skipped="2" errors="0" time="10\.500">/);
	assert.deepEqual(
		parseJunit(xml).map(t => t.name),
		parseJunit(report).map(t => t.name),
	);
});

test('masks paths, addresses and tokens in skip reasons', () => {
	assert.equal(cleanReason('opt-in: set GL_E2E_CLI_INSIDERS=1'), 'opt-in: set GL_E2E_CLI_INSIDERS=1');
	assert.equal(cleanReason('see https://github.com/x/y/issues/1'), 'see https://github.com/x/y/issues/1');
	assert.equal(cleanReason('Not on Cursor/Windsurf'), 'Not on Cursor/Windsurf');
	assert.equal(cleanReason('dir=/home/jane/x missing'), 'dir=<path> missing');
	assert.equal(cleanReason('at file:///home/jane/x'), 'at <path>');
	assert.equal(cleanReason('in C:\\Users\\Jane Doe\\AppData\\x.json'), 'in <path>');
	assert.equal(cleanReason('on \\\\server\\share\\x'), 'on <path>');
	assert.equal(cleanReason('for qa+1@mail.example.com'), 'for <email>');
	assert.equal(cleanReason('token eyJhbGciOi.eyJzdWIi.c2ln'), 'token <redacted>');
	assert.equal(cleanReason(`key ${'a1'.repeat(20)}`), 'key <redacted>');
	assert.equal(cleanReason(`${'x '.repeat(55)}${'a1'.repeat(20)}`).includes('a1'), false, 'masked before it is cut');
	assert.equal(cleanReason(''), 'no reason given');
});

test('masks credentials, profile folders and paths in the forms they reach a skip reason', () => {
	for (const [reason, expected] of [
		['clone of https://jane:pa55@localhost/x failed', 'clone of https://<redacted>@localhost/x failed'],
		['clone of https://jane:pa55@host.example/x', 'clone of https://<redacted>@host.example/x'],
		['GET https://api.example/?token=abc123&page=2', 'GET https://api.example/?token=<redacted>&page=2'],
		['password=hunter2 rejected', 'password=<redacted> rejected'],
		['MY_API_KEY=abc rejected', 'MY_API_KEY=<redacted> rejected'],
		['Bearer abc.def refused', 'Bearer <redacted> refused'],
		['key AKIAIOSFODNN7EXAMPLE', 'key <redacted>'],
		['key ATATT3xFfGF0abc=1', 'key <redacted>=1'],
		['key lin_api_abcdef', 'key <redacted>'],
		['path→/home/jane/x', 'path→<path>'],
		['in ..\\..\\Users\\jane\\x', 'in <path>'],
		['in C:\\Users\\Jane Doe', 'in <path>'],
		['in C:\\Users\\Jane Doe\\file.json (os error)', 'in <path> (os error)'],
		['ws=/home/Jane Doe/x missing', 'ws=<path> missing'],
	]) {
		assert.equal(cleanReason(reason), expected);
	}
});

test('leaves the usual skip reasons as they are', () => {
	for (const reason of [
		'Editor has no standard activity bar (e.g. Cursor)',
		'GK_E2E_ACCESS_TOKEN_COOKIE is not set',
		'E2E_GITLAB_REPO_URL is not set to a canonical GitLab.com project URL',
		'Not set: GK_E2E_GITHUB_TOKEN, GK_E2E_GITLAB_TOKEN',
		'Permission check not applicable on Windows',
		'ETXTBSY and a missing executable bit are POSIX states',
		'Positron does not render decorations on a 50K+ line file',
		'needs a Bearer token',
	]) {
		assert.equal(cleanReason(reason), reason);
	}
});

test('a known bug without an issue number sends no text of its annotation', () => {
	const [pinned] = parseJunit(
		junit(
			testcase(
				'pinned',
				'<properties>\n<property name="fail" value="Broken for jane in /home/jane">\n</property>\n</properties>',
			),
		),
	);
	assert.equal(pinned.issue, 'no issue number');
	const xml = toCleanJunit([pinned], undefined);
	assert.match(xml, /<property name="known-bug" value="no issue number"\/>/);
	assert.doesNotMatch(xml, /Broken|jane/);
});

test('an <error> is a failure and its text is not sent', () => {
	const cases = parseJunit(
		junit(
			testcase(
				'crashes',
				'<error message="boom in /home/jane" type="Error">\n<![CDATA[stack /home/jane]]>\n</error>',
			),
		),
	);
	assert.equal(cases[0].outcome, 'failed');
	const xml = toCleanJunit(cases, undefined);
	assert.match(xml, /failures="1".*\n.*\n.*\n<failure type="FAILURE" message="The test failed in CI"\/>/);
	assert.doesNotMatch(xml, /boom|jane|<error/);
});

test('a fixme is a skip with its reason', () => {
	const [test] = parseJunit(
		junit(
			testcase(
				'later',
				'<properties>\n<property name="fixme" value="waits for the API">\n</property>\n</properties>\n<skipped>\n</skipped>',
			),
		),
	);
	assert.equal(test.outcome, 'skipped');
	assert.equal(test.reason, 'waits for the API');
});

test('the key is the same for a report written on Windows', () => {
	const [windows] = parseJunit(junit(testcase('opens', '', 'graph\\rows.test.ts')));
	assert.equal(windows.file, 'graph/rows.test.ts');
});

test('refuses a repeated key, an empty report and one that is cut short', () => {
	assert.throws(
		() => parseJunit(junit(testcase('Graph › opens'), testcase('Graph › opens'))),
		/1 test name\(s\) repeat.*rename one of each: "graph\.test\.ts › Graph › opens"$/,
	);
	assert.equal(parseJunit(junit(testcase('opens'), testcase('opens', '', 'blame.test.ts'))).length, 2);
	assert.throws(() => parseJunit(junit()), /holds no tests/);
	assert.throws(() => parseJunit(report.slice(0, report.indexOf('</testsuite>'))), /cut short/);
	assert.throws(() => parseJunit(report.slice(0, -5)), /not well-formed/);
	assert.throws(() => parseJunit(junit(testcase('outer', testcase('inner')))), /without a name or a file/);
});

test('counts summary entries that match no test', () => {
	const { cases, unmatched } = markFromSummary(parseJunit(report), { flaky: ['graph.test.ts > renamed'] });
	assert.equal(unmatched, 1);
	assert.equal(countCases(cases).flaky, 0);
});

test('picks the editors this attempt tested, or the newest ones when only the sending is re-run', async () => {
	await withReports(
		async root => {
			const names = (/** @type {number} */ attempt, /** @type {number} */ tested) =>
				findReports(root, attempt, tested).map(s => `${s.editor} ${s.os} ${s.attempt}`);
			assert.deepEqual(names(1, 1), ['positron Linux 1', 'vscode Linux 1']);
			assert.deepEqual(names(2, 2), ['positron Linux 2']);
			assert.deepEqual(names(3, 2), ['positron Linux 2', 'vscode Linux 1']);
			assert.deepEqual(names(3, 3), []);
			assert.deepEqual(names(4, 3), []);
			assert.deepEqual(findReports(join(root, 'none'), 1, 1), []);
		},
		{
			'vscode-Linux-1/junit.xml': report,
			'positron-Linux-1/junit.xml': report,
			'positron-Linux-2/junit.xml': report,
		},
	);
});

test('an editor that broke before its report gets a warning, and nobody is sent again as a new attempt', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(
				async root => {
					const { code, output, page } = await run(root, { ...env, GITHUB_RUN_ATTEMPT: '2' });
					assert.equal(code, 0);
					assert.equal(requests.length, 0);
					assert.match(
						output,
						/^::warning title=TestQuality::positron: not sent — its E2E job left no readable/m,
					);
					assert.match(page, /⚠️ positron: not sent/);
					assert.match(page, /➖ vscode: no report from this attempt/);
					assert.match(page, /➖ windsurf: no report from this attempt/);
					assert.doesNotMatch(page, /➖ positron|✅/);
				},
				{
					'positron-Linux-1/junit.xml': report,
					'positron-Linux-2/started': '',
					'vscode-Linux-1/junit.xml': report,
					'windsurf-Linux-1/junit.xml': report,
				},
			),
	);
});

for (const { name, attempt, tested, expected } of [
	{ name: 'tested again without a trace', attempt: '2', tested: '2', expected: /attempt 2 left no E2E reports/ },
	{ name: 'lost, then only the sending is re-run', attempt: '3', tested: '2', expected: /attempt 2 left no E2E/ },
	{ name: 'at an unknown attempt', attempt: '2', tested: '', expected: /unknown which attempt ran the E2E tests/ },
]) {
	test(`earlier reports are not sent as new: E2E ${name}`, async () => {
		await withServer(
			(_, response) => response.end('{"run_id":1}'),
			(env, requests) =>
				withReports(
					async root => {
						const { code, page } = await run(root, {
							...env,
							GITHUB_RUN_ATTEMPT: attempt,
							E2E_TESTED_ATTEMPT: tested,
						});
						assert.equal(code, 0);
						assert.equal(requests.length, 0);
						assert.match(page, /⚠️ Nothing was sent to TestQuality/);
						assert.match(page, expected);
					},
					{ 'vscode-Linux-1/junit.xml': report, 'positron-Linux-1/junit.xml': report },
				),
		);
	});
}

test('the script learns the tested attempt from a job that is re-run with the E2E jobs only', async () => {
	const { jobs } = parse(await readFile(resolve(import.meta.dirname, '../../.github/workflows/ci.yml'), 'utf8'));
	assert.equal(jobs['e2e-attempt'].needs, 'e2e-tests');
	assert.equal(jobs['e2e-attempt'].outputs.tested, '${{ steps.attempt.outputs.tested }}');
	assert.ok(jobs['e2e-testquality'].needs.includes('e2e-attempt'));
	const send = jobs['e2e-testquality'].steps.at(-1);
	assert.equal(send.env.E2E_TESTED_ATTEMPT, '${{ needs.e2e-attempt.outputs.tested }}');
});

test('the workflow does not send after a failed download, which can leave only the reports of earlier attempts', async () => {
	const workflow = parse(await readFile(resolve(import.meta.dirname, '../../.github/workflows/ci.yml'), 'utf8'));
	/** @type {Record<string, unknown>[]} */
	const steps = workflow.jobs['e2e-testquality'].steps;
	const download = steps.findIndex(s => String(s.uses).startsWith('actions/download-artifact@'));
	const send = steps.findIndex(s => String(s.run).includes('scripts/e2eTestQuality.mjs'));
	assert.ok(download >= 0 && send > download);
	assert.equal(steps[download]['continue-on-error'], undefined);
	assert.equal(steps[send].if, undefined);
});

test('an editor without a report is named next to the ones that were sent', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(
				async root => {
					const { page } = await run(root, env);
					assert.equal(requests.length, 1);
					assert.match(page, /✅ E2E vscode/);
					assert.match(page, /⚠️ windsurf: not sent — its E2E job left no readable JUnit report/);
				},
				{ 'vscode-Linux-1/junit.xml': report, 'windsurf-Linux-1/started': '' },
			),
	);
});

test('re-running only the sending job sends the last reports, linked to the attempt that tested them', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(async root => {
				const { page } = await run(root, {
					...env,
					GITHUB_RUN_ATTEMPT: '2',
					E2E_TESTED_ATTEMPT: '1',
					GITHUB_EVENT_NAME: 'workflow_dispatch',
				});
				assert.equal(requests.length, 1);
				assert.match(requests[0].body, /E2E vscode linux dispatch #4000\.2 main@347a671\r\n/);
				assert.match(requests[0].body, /actions\/runs\/77\/attempts\/1"/);
				assert.doesNotMatch(page, /➖/);
			}),
	);
});

test('a report accepted with warnings is linked and flagged', async () => {
	await withServer(
		(_, response) => response.end('{"hasWarnings":true,"run_id":1}'),
		env =>
			withReports(async root => {
				const { code, page } = await run(root, env);
				assert.equal(code, 0);
				assert.match(page, /✅ E2E vscode/);
				assert.match(page, /⚠️ E2E vscode.*accepted the report with warnings/);
			}),
	);
});

test('sends one run per editor and links it', async () => {
	await withServer(
		(_, response) => response.end('{"hasWarnings":false,"run_id":501,"run":{"id":502}}'),
		(env, requests) =>
			withReports(
				async root => {
					const { code, output, page } = await run(root, { ...env, GITHUB_RUN_ATTEMPT: '2' });

					assert.equal(code, 0);
					assert.equal(requests.length, 2);
					const [first, second] = requests;
					assert.equal(first.url, '/api/import_xml');
					assert.equal(first.authorization, `Bearer ${apiKey}`);
					assert.match(first.body, /name="project_id"\r\n\r\n11\r\n/);
					assert.match(first.body, /name="plan_id"\r\n\r\n22\r\n/);
					assert.match(first.body, /name="suite_id"\r\n\r\n33\r\n/);
					assert.match(
						first.body,
						/name="run_name"\r\n\r\nE2E vscode linux nightly #4000\.2 main@347a671\r\n/,
					);
					assert.match(first.body, /name="file"; filename="junit\.xml"/);
					assert.match(first.body, /<property name="flaky"/);
					assert.match(first.body, /actions\/runs\/77\/attempts\/2/);
					assert.doesNotMatch(first.body, /ENOENT|\/home|@example|ghp_|ATTACHMENT/);
					assert.match(second.body, /E2E windsurf linux nightly #4000\.2/);

					assert.match(
						page,
						/✅ E2E vscode linux nightly #4000\.2.*total 7.*\[open\]\(https:\/\/web\.example\/site\/gitkraken\/project\/11\/automation-runs\/501\)/,
					);
					assert.match(output, /::warning title=TestQuality::windsurf: no readable summary\.json/);
					assert.doesNotMatch(output + page, new RegExp(apiKey));
					assert.doesNotMatch(page, /with warnings/);
				},
				{
					'vscode-Linux-2/junit.xml': report,
					'vscode-Linux-2/summary.json': JSON.stringify(summary),
					'windsurf-Linux-2/junit.xml': report,
				},
			),
	);
});

for (const { status, expected } of [
	{ status: 401, expected: /not accepted — HTTP 401/ },
	{ status: 422, expected: /not accepted — HTTP 422/ },
	{ status: 503, expected: /HTTP 503\. The run may still exist/ },
]) {
	test(`HTTP ${status} is a visible warning, is sent once and prints neither the key nor the answer`, async () => {
		await withServer(
			(request, response) => {
				response.statusCode = status;
				response.end(`denied for ${request.headers.authorization}`);
			},
			(env, requests) =>
				withReports(async root => {
					const { code, output, page } = await run(root, env);
					assert.equal(code, 0);
					assert.equal(requests.length, 1);
					assert.match(output, expected);
					assert.match(output, /^::warning title=TestQuality::/m);
					assert.match(page, expected);
					assert.doesNotMatch(output + page, new RegExp(`${apiKey}|denied`));
				}),
		);
	});
}

test('an answer without a run id, a redirect and a dropped connection leave the run in doubt', async () => {
	/** @type {import('node:http').RequestListener[]} */
	const answers = [
		(_, response) => response.end('<html>'),
		(_, response) => response.writeHead(307, { Location: '/elsewhere' }).end(),
		request => request.socket.destroy(),
	];
	for (const answer of answers) {
		await withServer(answer, (env, requests) =>
			withReports(async root => {
				const { code, page } = await run(root, env);
				assert.equal(code, 0);
				assert.equal(requests.length, 1);
				assert.match(page, /⚠️ E2E vscode.*The run may still exist: look for this name in TestQuality/);
				assert.doesNotMatch(page, /✅/);
			}),
		);
	}
});

test('gives up at the time limit, before the answer or in the middle of it, and does not send again', async () => {
	/** @type {import('node:http').RequestListener[]} */
	const answers = [() => {}, (_, response) => void response.write('{"run_id":')];
	for (const answer of answers) {
		await withServer(answer, (env, requests) =>
			withReports(async root => {
				const { code, output, page } = await run(root, { ...env, TESTQUALITY_TIMEOUT_MS: '500' });
				assert.equal(code, 0);
				assert.equal(requests.length, 1);
				assert.match(output, /::warning.*no answer within 0\.5 s\. The run may still exist/);
				assert.match(page, /no answer within 0\.5 s/);
			}),
		);
	}
});

test('without a key or a variable it warns, exits 0 and sends nothing', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(async root => {
				for (const name of [
					'TESTQUALITY_API_KEY',
					'TESTQUALITY_API_BASE_URL',
					'TESTQUALITY_PROJECT_ID',
					'TESTQUALITY_PLAN_ID_E2E',
					'TESTQUALITY_FOLDER_ID_E2E',
				]) {
					const { code, output } = await run(root, { ...env, [name]: '' });
					assert.equal(code, 0);
					assert.match(output, new RegExp(`::warning.*Nothing was sent to TestQuality — not set: ${name}\n`));
				}

				const insecure = await run(root, { ...env, TESTQUALITY_API_BASE_URL: 'http://api.example' });
				assert.match(insecure.output, /TESTQUALITY_API_BASE_URL is not an https URL/);
				assert.match(insecure.page, /Nothing was sent to TestQuality/);
				assert.equal(requests.length, 0);
			}),
	);
});

test('a key that cannot be a header value is not printed', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(async root => {
				const { code, output, page } = await run(root, { ...env, TESTQUALITY_API_KEY: 'stub\nkey-value' });
				assert.equal(code, 0);
				assert.equal(requests.length, 0);
				assert.match(page, /the request broke off \(TypeError\)/);
				assert.doesNotMatch(output + page, /key-value/);
			}),
	);
});

test('a bad report does not stop the next editor', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(
				async root => {
					const { code, page } = await run(root, env);
					assert.equal(code, 0);
					assert.equal(requests.length, 1);
					assert.match(page, /⚠️ positron: not sent — 1 test name\(s\) repeat/);
					assert.match(page, /✅ E2E vscode/);
				},
				{
					'positron-Linux-1/junit.xml': junit(testcase('opens'), testcase('opens')),
					'vscode-Linux-1/junit.xml': report,
				},
			),
	);
});

test('a dry run prints the run name, counts and clean report, and never uses the network', async () => {
	await withServer(
		(_, response) => response.end('{"run_id":1}'),
		(env, requests) =>
			withReports(
				async root => {
					const { code, output, page } = await run(root, env, ['--dry-run']);
					assert.equal(code, 0);
					assert.equal(requests.length, 0);
					assert.equal(page, '');
					assert.match(
						output,
						/^Run name: E2E vscode linux nightly #4000\.1 main@347a671\nCounts: total 7, passed 1,/,
					);
					assert.match(output, /<\/testsuites>\n$/);

					const broken = await run(join(root, 'none'), env, ['--dry-run']);
					assert.equal(broken.code, 1);
				},
				{ 'vscode-Linux-1/junit.xml': report, 'vscode-Linux-1/summary.json': JSON.stringify(summary) },
			),
	);
});
