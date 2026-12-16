import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));
const bundles = { web: join('dist', 'browser', 'gitlens.js'), node: join('dist', 'gitlens.js') };

function createStandIn(name) {
	return new Proxy(function () {}, {
		get: function (target, key) {
			if (key === Symbol.toPrimitive) return () => name;
			if (key === 'prototype') return target.prototype;
			if (key === 'then' || typeof key === 'symbol') return undefined;
			return createStandIn(`${name}.${key}`);
		},
		apply: () => createStandIn(`${name}()`),
		construct: () => createStandIn(`new ${name}`),
	});
}

function loadBundle(target) {
	const file = join(repoRoot, bundles[target]);
	const code = readFileSync(file, 'utf8');
	const vscode = createStandIn('vscode');
	const module = { exports: {} };

	if (target === 'web') {
		const load = compileFunction(code, ['module', 'exports', 'require'], { filename: file });
		globalThis.self = globalThis;
		// KEEP: a web worker has none of these, so a bundle that needs one while loading must fail
		for (const name of ['process', 'Buffer', 'global', 'setImmediate', 'clearImmediate']) {
			delete globalThis[name];
		}
		load(module, module.exports, id => {
			if (id === 'vscode') return vscode;
			throw new Error(`Cannot find module '${id}' in a web worker`);
		});
	} else {
		const load = compileFunction(code, ['module', 'exports', 'require', '__filename', '__dirname'], {
			filename: file,
		});
		const nodeRequire = createRequire(file);
		load(module, module.exports, id => (id === 'vscode' ? vscode : nodeRequire(id)), file, dirname(file));
	}

	if (typeof module.exports.activate !== 'function') throw new Error('The bundle does not export `activate`');
}

const [target] = process.argv.slice(2);
if (target == null) {
	// KEEP: one process per bundle, because checking the web one removes globals
	const results = Object.keys(bundles).map(t =>
		spawnSync(process.execPath, [scriptPath, t], { stdio: 'inherit', timeout: 60_000 }),
	);
	process.exit(results.every(r => r.status === 0) ? 0 : 1);
}

if (!Object.hasOwn(bundles, target)) throw new Error(`Unknown target '${target}'; expected 'web' or 'node'`);

try {
	loadBundle(target);
	console.log(`[check-bundles] ${bundles[target]} loads`);
	process.exit(0);
} catch (ex) {
	const stack = String(ex?.stack ?? ex).split('\n');
	const start = Math.max(stack.indexOf(String(ex)), 0);
	const excerpt = stack.slice(start, start + 12).map(line => line.slice(0, 300));
	console.error(`[check-bundles] ${bundles[target]} threw while loading with a stand-in \`vscode\`\n`);
	console.error(excerpt.join('\n'));
	process.exit(1);
}
