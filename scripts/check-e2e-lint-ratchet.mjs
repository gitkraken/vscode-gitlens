import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const baselineFile = 'oxlint-suppressions.json';
const configFile = '.oxlintrc.json';
const allowedFiles = 'tests/e2e/';
const allowedRules = 'playwright/';

/** @typedef {Record<string, Record<string, { count: number }>>} Baseline */
/** @typedef {{ baseline: Baseline; config: string }} Base */

/**
 * @param {Baseline} baseline
 * @returns {Map<string, number>}
 */
function getTotals(baseline) {
	const totals = new Map();
	for (const rules of Object.values(baseline)) {
		for (const [rule, { count }] of Object.entries(rules)) {
			totals.set(rule, (totals.get(rule) ?? 0) + count);
		}
	}
	return totals;
}

/**
 * @param {Baseline} current
 * @param {Base | undefined} base
 * @param {(file: string) => boolean} exists
 * @returns {string[]}
 */
export function findProblems(current, base, exists) {
	const problems = [];
	for (const [file, rules] of Object.entries(current)) {
		if (!exists(file)) {
			problems.push(`${file}: no longer exists, run \`pnpm exec oxlint --prune-suppressions\``);
		}
		for (const rule of Object.keys(rules)) {
			if (!file.startsWith(allowedFiles) || !rule.startsWith(allowedRules)) {
				problems.push(`${file}: ${rule} can't be suppressed here, fix the violation instead`);
			}
		}
	}

	if (base != null) {
		const baseTotals = getTotals(base.baseline);
		for (const [rule, count] of getTotals(current)) {
			if (!base.config.includes(`"${rule}"`)) continue;

			const allowed = baseTotals.get(rule) ?? 0;
			if (count > allowed) {
				problems.push(`${rule}: ${count} suppressed, at most ${allowed} allowed`);
			}
		}
	}
	return problems;
}

/**
 * @param {string} root
 * @param {string[]} args
 */
function git(root, args) {
	return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** @param {string} root */
function resolveBase(root) {
	const ref = process.env.E2E_LINT_BASE;
	return ref
		? git(root, ['rev-parse', '--verify', `${ref}^{commit}`])
		: git(root, ['merge-base', 'HEAD', 'origin/main']);
}

function main() {
	const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
	const current = JSON.parse(readFileSync(path.join(root, baselineFile), 'utf8'));

	let base;
	try {
		const commit = resolveBase(root);
		const hasBaseline = git(root, ['ls-tree', '--name-only', commit, '--', baselineFile]) !== '';
		base = {
			baseline: hasBaseline ? JSON.parse(git(root, ['show', `${commit}:${baselineFile}`])) : {},
			config: git(root, ['show', `${commit}:${configFile}`]),
		};
	} catch (ex) {
		console.error(`Unable to read the base ${baselineFile}: ${ex.stderr || ex.message}`);
		process.exitCode = process.env.CI ? 1 : 0;
	}

	const problems = findProblems(current, base, file => existsSync(path.join(root, file)));
	if (problems.length) {
		console.error(`E2E lint baseline may only shrink:\n${problems.map(p => `  - ${p}`).join('\n')}`);
		process.exitCode = 1;
		return;
	}

	console.log(`E2E lint baseline: ${[...getTotals(current)].map(([rule, count]) => `${rule} ${count}`).join(', ')}`);
}

if (process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
