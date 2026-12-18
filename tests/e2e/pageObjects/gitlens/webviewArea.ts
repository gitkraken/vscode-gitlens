import type { FrameLocator } from '@playwright/test';
import { MaxTimeout } from '../../timeouts.js';
import type { GitLensPage, GitLensWebviewPurpose } from '../gitLensPage.js';

export abstract class GitLensWebviewArea {
	constructor(
		protected readonly gitlens: GitLensPage,
		private readonly title: string,
		private readonly purpose: GitLensWebviewPurpose,
	) {}

	// KEEP: resolve per call — the frame is bound to its iframe's position, which shifts as webviews open and close
	findFrame(timeout = MaxTimeout / 2): Promise<FrameLocator | null> {
		return this.gitlens.getGitLensWebview(this.title, this.purpose, timeout);
	}

	async frame(timeout = MaxTimeout / 2): Promise<FrameLocator> {
		const frame = await this.findFrame(timeout);
		if (frame == null) {
			throw new Error(`GitLens webview '${this.title}' (${this.purpose}) not found within ${timeout}ms`);
		}

		return frame;
	}
}
