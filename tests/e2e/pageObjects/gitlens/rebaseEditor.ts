import type { FrameLocator, Locator } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { MaxTimeout } from '../../timeouts.js';
import type { GitLensPage } from '../gitLensPage.js';
import { GitLensWebviewArea } from './webviewArea.js';

export class RebaseEditor extends GitLensWebviewArea {
	constructor(gitlens: GitLensPage) {
		super(gitlens, 'Interactive Rebase', 'customEditor');
	}

	get tab(): Locator {
		return this.gitlens.editorArea.getByRole('tab', { name: /Interactive Rebase/i });
	}

	async open(todoFilePath: string): Promise<RebaseEditorContent> {
		await this.gitlens.openFile(todoFilePath, true);
		await expect(this.tab).toBeVisible({ timeout: MaxTimeout });

		const content = new RebaseEditorContent(await this.frame(MaxTimeout * 3));
		await expect(content.commits).not.toHaveCount(0, { timeout: MaxTimeout });
		return content;
	}

	// KEEP: the document, not the file — an edit stays unsaved until an action such as Start saves it
	private async getTodo(): Promise<string[]> {
		const documents = await this.gitlens.getDocumentsInTabs('file');
		const todo = documents.find(d => d.viewType === 'gitlens.rebase');
		return (todo?.text ?? '')
			.split(/\r?\n/)
			.filter(l => l.trim() && !l.startsWith('#'))
			.map(l => l.replace(/^(\S+) [0-9a-f]{7,40} (?:# )?/, '$1 '));
	}

	async expectTodo(lines: string[]): Promise<void> {
		await expect.poll(() => this.getTodo(), { timeout: MaxTimeout }).toEqual(lines);
	}

	async start(content: RebaseEditorContent): Promise<void> {
		await this.clearNotifications();
		const clickedAt = performance.now();
		await content.startButton.click();
		await expect(this.tab).toBeHidden({ timeout: MaxTimeout });
		// KEEP: puts the time in the HTML and JSON reports — a slow close would otherwise pass unseen
		test.info().annotations.push({
			type: 'start-to-closed',
			description: `${Math.round(performance.now() - clickedAt)} ms`,
		});
	}

	async abort(content: RebaseEditorContent): Promise<void> {
		await this.clearNotifications();
		await content.abortButton.click();
		await expect(this.tab).toBeHidden({ timeout: MaxTimeout });
	}

	// KEEP: a toast covers the footer buttons and swallows the click — seen with Windsurf's announcement toast
	private async clearNotifications(): Promise<void> {
		await this.gitlens.executeCommandIfAvailable('notifications.clearAll').catch(() => undefined);
	}
}

export class RebaseEditorContent {
	constructor(private readonly frame: FrameLocator) {}

	get list(): Locator {
		return this.frame.locator('lit-virtualizer');
	}

	get commits(): Locator {
		return this.list.locator('[data-type="commit"]');
	}

	// KEEP: by position — which commit the editor lists first is what the caller checks
	get firstRow(): Locator {
		return this.list.locator('gl-rebase-entry').first().getByRole('listitem');
	}

	get updateRefBadges(): Locator {
		return this.frame.locator('gl-ref-overflow-chip');
	}

	get preservesMergesBanner(): Locator {
		return this.frame.locator('.preserves-merges-banner');
	}

	get startButton(): Locator {
		return this.frame.locator('gl-button').filter({ hasText: 'Start Rebase' });
	}

	get abortButton(): Locator {
		return this.frame.locator('gl-button[appearance="secondary"]').filter({ hasText: 'Abort' });
	}

	commit(message: string): Locator {
		return this.list.getByRole('listitem', { name: `, ${message}, ` });
	}

	action(message: string): Locator {
		return this.commit(message).locator('.action-select');
	}

	updateRefBadge(message: string): Locator {
		return this.commit(message).locator('gl-ref-overflow-chip');
	}

	async select(...messages: string[]): Promise<void> {
		for (const [i, message] of messages.entries()) {
			await this.commit(message).click({ modifiers: i > 0 ? ['ControlOrMeta'] : [] });
			await expect(this.commit(message)).toHaveClass(/\bentry--selected\b/, { timeout: MaxTimeout });
		}
	}

	async getCommitMessages(): Promise<string[]> {
		return this.commits.evaluateAll(els =>
			els.map(el => (el.getAttribute('aria-label') ?? '').split(', ').slice(1, -1).join(', ')),
		);
	}

	async expectOrder(messages: string[]): Promise<void> {
		await expect.poll(() => this.getCommitMessages(), { timeout: MaxTimeout }).toEqual(messages);
	}
}
