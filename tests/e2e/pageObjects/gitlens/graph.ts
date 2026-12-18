import type { GitLensPage } from '../gitLensPage.js';
import { GitLensWebviewArea } from './webviewArea.js';

export class CommitGraph extends GitLensWebviewArea {
	constructor(gitlens: GitLensPage) {
		super(gitlens, 'Graph', 'webviewView');
	}
}
