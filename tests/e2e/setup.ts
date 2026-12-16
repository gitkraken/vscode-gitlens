import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import * as process from 'node:process';
import type { FullConfig } from '@playwright/test';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

// SEE: Playwright passes global setup every configured project, not the `--project` selection (runner/index.js filterProjects)
function selectedProjectPatterns(argv: readonly string[]): RegExp[] | undefined {
	const names: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const argument = argv[i];
		if (argument.startsWith('--project=')) {
			names.push(argument.slice('--project='.length));
		} else if (argument === '--project') {
			while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
				names.push(argv[++i]);
			}
		}
	}
	if (!names.length) return undefined;

	return names.map(name => new RegExp(`^${name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`, 'i'));
}

// oxlint-disable-next-line import/no-default-export
export default async (config: FullConfig): Promise<void> => {
	const rootDir = path.resolve(__dirname, '../..');

	const buildStamp = process.env.GL_E2E_BUILD_STAMP;
	if (buildStamp) {
		execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'e2eBuildStamp.mjs'), 'verify', buildStamp], {
			cwd: rootDir,
			stdio: 'inherit',
		});
	}

	execSync('pnpm run build:e2e-runner', { cwd: rootDir, stdio: 'inherit' });

	const selected = selectedProjectPatterns(process.argv);
	const needsVSCode = config.projects.some(p => {
		if (selected != null && !selected.some(pattern => pattern.test(p.name))) return false;

		const use = (p.use ?? {}) as { editorExecutablePath?: string };
		return !use.editorExecutablePath;
	});
	if (needsVSCode) {
		await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? 'stable');
	}
};
