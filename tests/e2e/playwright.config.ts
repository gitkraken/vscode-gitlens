import * as process from 'node:process';
import { defineConfig } from '@playwright/test';
import { editors } from './editors.js';

interface CustomOptions {
	editorId: string;
	editorExecutablePath: string;
}

// Opting in is not only `--grep @performance`: selecting the spec by file path (IDE runner, `--ui`,
// the HTML report), or an explicit env var, must also lift `grepInvert` — otherwise those paths run
// zero tests and report a misleading "No tests found" instead of the perf spec.
const performanceRequested =
	process.env.GITLENS_E2E_PERFORMANCE === '1' ||
	process.argv.some((argument, index) => {
		// Separated form (`--grep @performance` / `-g @performance`) — the pattern is the NEXT argument.
		if (argument === '--grep' || argument === '-g') {
			return process.argv[index + 1]?.includes('@performance') ?? false;
		}
		// Joined form (`--grep=@performance` / `-g@performance`) — the pattern is part of THIS argument.
		if (argument.startsWith('--grep=')) return argument.includes('@performance');
		if (argument.startsWith('-g') && argument !== '-g') return argument.includes('@performance');
		// File-selection form — running `graphPerformance.test.ts` directly (by path, IDE runner, `--ui`,
		// or the HTML report) selects the spec without ever passing `--grep`.
		if (argument.includes('graphPerformance')) return true;

		return false;
	});

const reportDir = process.env.GL_E2E_REPORT_DIR ?? '../../out/e2e-report';

// oxlint-disable-next-line import/no-default-export
export default defineConfig<CustomOptions>({
	use: {
		// Bound individual actions. Playwright's default is 0 — wait for actionability forever — so a click
		// on an element that never becomes actionable (a notification toast over the button, a webview that
		// never settles) consumes the whole test budget and reports a bare `Test timeout` naming nothing.
		// With a bound, the failure names the locator instead, and the test gives its remaining time back.
		actionTimeout: 30000,
		headless: true, // Ensure headless mode is enabled
		viewport: { width: 1920, height: 1080 },
		// KEEP: CI keeps the failed attempt's own trace; not in the benchmark, whose timings tracing would skew
		trace: process.env.CI && !performanceRequested ? 'retain-on-failure' : 'on-first-retry',
		video: 'on-first-retry',
		screenshot: 'only-on-failure',
	},
	// KEEP: the benchmark runs this config right after the functional run — report only the functional run
	reporter:
		process.env.CI && !performanceRequested
			? [
					['list'],
					['html', { open: 'never', outputFolder: `${reportDir}/html` }],
					['json', { outputFile: `${reportDir}/results.json` }],
					['junit', { outputFile: `${reportDir}/junit.xml` }],
				]
			: 'list',
	timeout: 60000, // 1 minute
	retries: process.env.CI ? 2 : 0,
	forbidOnly: Boolean(process.env.CI),
	fullyParallel: true,
	workers: process.env.CI ? 4 : 8,
	expect: {
		timeout: 60000, // 1 minute
	},
	globalSetup: './setup',
	testDir: './specs',
	// KEEP: a separate dir — Playwright clears outputDir at start, and the benchmark would wipe the functional run's traces
	outputDir: performanceRequested ? '../../out/test-results-performance' : '../../out/test-results',
	// One project per editor (see editors.ts). VS Code is always registered; a fork is registered only
	// when its binary path env var is set, so a plain `pnpm test:e2e` (no --project) runs just VS Code
	// instead of trying to launch forks that aren't provisioned locally.
	projects: editors
		.filter(e => e.id === 'vscode' || process.env[e.envVar])
		.map(e => ({
			name: e.id,
			use: {
				editorId: e.id,
				editorExecutablePath: e.envVar ? (process.env[e.envVar] ?? '') : '',
			},
			// Performance specs are opt-in through an explicit `--grep @performance`; forks additionally
			// opt out of editor-incompatible specs via `@no-fork` (see docs/testing.md).
			grepInvert: performanceRequested
				? e.id === 'vscode'
					? undefined
					: /@no-fork/
				: e.id === 'vscode'
					? /@performance/
					: /@(?:no-fork|performance)/,
			// All CI projects inherit the top-level retry budget. Login-walled forks (Cursor and Kiro),
			// whose deterministic sign-in-wall failures shouldn't be retried, are excluded from the CI
			// matrix entirely via editors.ts `runInCI: false`, so no per-project retry override is needed
			// here — and the experimental fork that DOES run (Positron) needs the retries to recover from
			// the transient render/launch contention flakes that a multi-worker CI runner induces.
		})),
	testMatch: '*.test.ts',
});
