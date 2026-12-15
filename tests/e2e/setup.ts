import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import * as process from 'node:process';
import type { FullConfig } from '@playwright/test';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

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

	// Pre-download VS Code only if a selected project needs it — i.e. one whose editor binary path is
	// empty (the `vscode` project). Fork-only runs (Cursor/Windsurf/Kiro/…) skip the download.
	// If Playwright doesn't filter `config.projects` by `--project` here, this safely degrades to
	// "download whenever the vscode project is registered" (which it always is).
	const needsVSCode = config.projects.some(p => {
		// `use` is optional on a Playwright project — default to {} so a project without it doesn't throw.
		const use = (p.use ?? {}) as { editorExecutablePath?: string };
		return !use.editorExecutablePath;
	});
	if (needsVSCode) {
		// Match the channel the worker fixture resolves (vscodeOptions.vscodeVersion ?? 'stable') so we
		// don't pre-download the wrong build when VSCODE_VERSION targets a non-stable channel.
		await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? 'stable');
	}
};
