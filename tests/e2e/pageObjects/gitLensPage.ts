import type { FrameLocator, Locator } from '@playwright/test';
import { expect } from '@playwright/test';
import type { AccountStatus, SimulationState } from '../../../src/plus/gk/__debug__accountDebug.js';
import { MaxTimeout, ShortTimeout } from '../timeouts.js';
import { CommitGraph } from './gitlens/graph.js';
import { VSCodePage } from './vscodePage.js';

export type FileAnnotationGlyph = { lineNumber: number; line: string; decoration: string; fill: string };
export type GitLensWebviewPurpose = 'webviewView' | 'webviewPanel' | 'customEditor';

/**
 * Page object for GitLens-specific UI interactions.
 * Extends VSCodePage with GitLens views, commands, and components.
 */
export class GitLensPage extends VSCodePage {
	readonly graph = new CommitGraph(this);

	async isActivated(): Promise<boolean> {
		return this.gitlensTab.isVisible();
	}

	/**
	 * Simulate a subscription state for testing Pro features.
	 * This allows tests to access Pro-gated features like worktrees.
	 *
	 * The debug module is loaded asynchronously after extension activation,
	 * so we retry the command until it succeeds.
	 *
	 * @param state - Subscription state
	 */
	async startSubscriptionSimulation(
		state: SimulationState = { state: 6 /*SubscriptionState.Paid*/, planId: 'pro' },
	): Promise<{ success: boolean } & Disposable & AsyncDisposable> {
		if (!(await this.waitForCommand('gitlens.plus.simulate.subscription'))) {
			throw new Error('gitlens.plus.simulate.subscription command not found');
		}

		const success = await this.executeCommand<boolean>('gitlens.plus.simulate.subscription', state);
		// Wait for the subscription change event to propagate through the system
		await this.page.waitForTimeout(ShortTimeout);
		return {
			success: success,
			// `using` calls the SYNC disposer and drops whatever it returns, so teardown can't be awaited
			// through it — `asyncDispose` below is the awaited path. What the sync one has to guarantee is
			// that its floating promise never surfaces as an UNHANDLED rejection: the worker fixture
			// force-kills the editor before closing it, so a late `evaluate()` lands on a dead HTTP server
			// and rejects with `SocketError: other side closed`. Unhandled, that takes the whole worker
			// down — Playwright reports it as "errors were not a part of any test", turning a run whose
			// every test passed into a red one. Swallowing is right here precisely because this path can't
			// report anyway; callers that need to know use the async disposer.
			[Symbol.dispose]: () => {
				void this.stopSubscriptionSimulation().catch(() => {});
			},
			[Symbol.asyncDispose]: () => this.stopSubscriptionSimulation(),
		};
	}

	async stopSubscriptionSimulation(): Promise<void> {
		await this.executeCommand('gitlens.plus.simulate.subscription', { state: null });
	}

	async getAccountStatus(): Promise<AccountStatus> {
		return this.executeCommand<AccountStatus>('gitlens.plus.accountStatus');
	}

	/**
	 * Wait for GitLens extension to fully activate
	 * This is indicated by the GitLens activity bar icon becoming visible
	 */
	async waitForActivation(timeout = MaxTimeout): Promise<void> {
		await this.gitlensTab.waitFor({ state: 'visible', timeout: timeout });
	}

	/** The GitLens activity bar tab */
	get gitlensTab(): Locator {
		return this.activityBar.getTab('GitLens', true);
	}

	/** The GitLens Inspect activity bar tab */
	get gitlensInspectTab(): Locator {
		return this.activityBar.getTab('GitLens Inspect', true);
	}

	/**
	 * Open the GitLens sidebar and ensure it's visible.
	 * Handles the case where the sidebar may be hidden.
	 * Only clicks the tab if it's not already active (to avoid closing it).
	 */
	async openGitLensSidebar(): Promise<void> {
		await this.sidebar.open();
		await this.activityBar.openTab('GitLens', true);
	}

	/**
	 * Open the GitLens Inspect sidebar.
	 * Only clicks the tab if it's not already active (to avoid closing it).
	 */
	async openGitLensInspect(): Promise<void> {
		await this.sidebar.open();
		await this.activityBar.openTab('GitLens Inspect', true);
	}

	// ============================================================================
	// GitLens Sidebar Views
	// ============================================================================

	/** Launchpad section in GitLens sidebar */
	get launchpadViewSection(): Locator {
		return this.sidebar.getSection(/Launchpad.*Section/i);
	}

	/** Launchpad tree in GitLens sidebar */
	get launchpadViewTreeView(): Locator {
		return this.sidebar.getTree(/^Launchpad/i);
	}

	async showLaunchpadView(): Promise<void> {
		await this.executeCommand('gitlens.showLaunchpad');
	}

	// ============================================================================
	// GitLens Inspect Views
	// ============================================================================

	/** Inspect section in GitLens Inspect sidebar */
	get inspectViewSection(): Locator {
		return this.sidebar.getSection(/^Inspect/);
	}

	/** Inspect webview in GitLens Inspect sidebar */
	get inspectViewWebview(): Promise<FrameLocator | null> {
		return this.getGitLensWebview('Inspect', 'webviewView');
	}

	/** Line History section in GitLens Inspect sidebar */
	get lineHistoryViewSection(): Locator {
		return this.sidebar.getSection(/^Line History/i);
	}

	/** Line History tree in GitLens Inspect sidebar */
	get lineHistoryViewTreeView(): Locator {
		return this.sidebar.getTree(/^Line History/i);
	}

	async showLineHistoryView(): Promise<void> {
		await this.executeCommand('gitlens.showLineHistoryView');
	}

	/** File History section in GitLens Inspect sidebar */
	get fileHistoryViewSection(): Locator {
		return this.sidebar.getSection(/^File History/i);
	}

	/** File History tree in GitLens Inspect sidebar */
	get fileHistoryViewTreeView(): Locator {
		return this.sidebar.getTree(/^File History/i);
	}

	async showFileHistoryView(): Promise<void> {
		await this.executeCommand('gitlens.showFileHistoryView');
	}

	/** Visual History section in GitLens Inspect sidebar */
	get visualHistoryViewSection(): Locator {
		return this.sidebar.getSection(/^Visual File History/i);
	}

	/** Visual History webview in GitLens Inspect sidebar */
	get visualHistoryViewWebview(): Promise<FrameLocator | null> {
		return this.getGitLensWebview('Visual File History', 'webviewView');
	}

	async showVisualFileHistoryView(): Promise<void> {
		await this.executeCommand('gitlens.showTimelineView');
	}

	/** Search & Compare section in GitLens Inspect sidebar */
	get searchCompareViewSection(): Locator {
		return this.sidebar.getSection(/^Search & Compare/i);
	}

	/** Search & Compare tree in GitLens Inspect sidebar */
	get searchCompareViewTreeView(): Locator {
		return this.sidebar.getTree(/^Search & Compare/i);
	}

	async showSearchAndCompareView(): Promise<void> {
		await this.executeCommand('gitlens.showSearchAndCompareView');
	}

	// ============================================================================
	// Commit Graph View
	// ============================================================================

	/** GitLens tab in the bottom panel — only present once a user moves the Graph there */
	get gitlensPanel(): Locator {
		return this.panel.getTab('GitLens', true);
	}

	/** Commit Graph view section in the GitLens sidebar */
	get commitGraphViewSection(): Locator {
		// Side-bar panes expose their header as `role="button"` named "<title> Section" — here
		// "Commit Graph: <repo> Section" — in both the gated (Community) and loaded (Pro) states.
		// Anchored at the start so it can't also match the pane's "GitLens: Commit Graph: <repo>
		// actions" toolbar, and `.first()` because the repo suffix makes the name unstable to assert
		// exactly.
		return this.sidebar.getSection(/^Commit Graph/i).first();
	}

	/** Commit Graph webview */
	get commitGraphViewWebview(): Promise<FrameLocator | null> {
		return this.graph.findFrame();
	}

	async showCommitGraphView(): Promise<void> {
		await this.executeCommand('gitlens.showGraphView');
	}

	// ============================================================================
	// GitLens Status Bar Items
	// ============================================================================

	/** The "Show Commit Graph" status bar button */
	get commitGraphStatusBarItem(): Locator {
		return this.statusBar.getItem(/Show the GitLens Commit Graph/i);
	}

	/** The Launchpad status bar item */
	get launchpadStatusBarItem(): Locator {
		return this.statusBar.getItem(/GitLens Launchpad/i);
	}

	// ============================================================================
	// GitLens View/WebviewView Commands
	// ============================================================================

	async showGitLensView(): Promise<void> {
		await this.executeCommand('gitlens.views.scm.grouped.focus');
	}

	get gitlensViewSection(): Locator {
		return this.sidebar.getSection(/GitLens/i);
	}

	get gitlensViewTreeView(): Locator {
		return this.sidebar.getTree(/GitLens/i);
	}

	async showRepositoriesView(): Promise<void> {
		await this.executeCommand('gitlens.showRepositoriesView');
	}

	async showCommitsView(): Promise<void> {
		await this.executeCommand('gitlens.showCommitsView');
	}

	async showBranchesView(): Promise<void> {
		await this.executeCommand('gitlens.showBranchesView');
	}

	async showRemotesView(): Promise<void> {
		await this.executeCommand('gitlens.showRemotesView');
	}

	async showStashesView(): Promise<void> {
		await this.executeCommand('gitlens.showStashesView');
	}

	async showTagsView(): Promise<void> {
		await this.executeCommand('gitlens.showTagsView');
	}

	async showWorktreesView(): Promise<void> {
		await this.executeCommand('gitlens.showWorktreesView');
	}

	async collapseOtherSideBarPanes(): Promise<void> {
		const panes = this.sidebar.locator.locator('.pane-header');
		const gitlens = panes.and(this.page.locator('[aria-label="GitLens Section"]'));
		// KEEP: with the container not shown yet no pane is visible, and the check below would pass at once
		await expect(gitlens).toBeVisible({ timeout: MaxTimeout * 3 });

		const expanded = panes
			.and(this.page.locator('[aria-expanded="true"]:not([aria-label="GitLens Section"])'))
			.filter({ visible: true });
		// KEEP: panes can still be rendering when the container opens, so collapse until none is left
		let failure: Error | undefined;
		await expect(async () => {
			for (let i = await expanded.count(); i > 0; i--) {
				await expanded
					.first()
					.locator('.title')
					.click({ timeout: ShortTimeout * 2 });
			}
			await expect(expanded).toHaveCount(0, { timeout: ShortTimeout });
			// KEEP: a sibling pane can render after the GitLens pane shows, so none may expand for a while after
			const late = await expanded
				.first()
				.waitFor({ timeout: ShortTimeout * 2 })
				.then(
					() => true,
					() => false,
				);
			if (late) throw new Error('a side bar pane expanded after the others were collapsed');
		})
			.toPass({ timeout: MaxTimeout })
			.catch((ex: unknown) => {
				failure = ex instanceof Error ? ex : undefined;
			});
		expect(
			await expanded.evaluateAll(els => els.map(e => e.getAttribute('aria-label') ?? '')),
			`side bar panes left expanded besides GitLens${failure != null ? `; last attempt: ${failure.message.split('\n')[0]}` : ''}`,
		).toEqual([]);
	}

	async getWorktreeNames(): Promise<string[]> {
		const names = await this.gitlensViewTreeView
			.locator('[role="treeitem"][aria-level="1"] .label-name')
			.allInnerTexts();
		return names.filter(n => n !== 'WORKTREES');
	}

	async startWorktreeCreateWizard(): Promise<void> {
		await this.executeCommand('gitlens.git.worktree.create');
	}

	async showContributorsView(): Promise<void> {
		await this.executeCommand('gitlens.showContributorsView');
	}

	// ============================================================================
	// GitLens Webviews
	// ============================================================================

	// ============================================================================
	// Blame Annotations
	// ============================================================================

	/**
	 * Toggle file blame annotations on the active editor.
	 */
	async toggleFileBlame(): Promise<void> {
		await this.executeCommand('gitlens.toggleFileBlame');
	}

	/**
	 * Check if blame annotations are currently visible in the active editor.
	 *
	 * VS Code renders GitLens gutter blame decorations as CSS `::before`
	 * pseudo-elements on `<span>` elements within `.view-lines`. The decoration
	 * class names contain the `ced-` prefix (content editor decoration).
	 *
	 * @param expectedText — Text to search for in `::before` content (e.g. commit message or date pattern)
	 */
	async hasBlameAnnotations(expectedText: string): Promise<boolean> {
		return this.page.evaluate((pattern: string) => {
			// Blame decorations live on <span> elements inside .view-lines with ced-* classes
			const candidates = document.querySelectorAll('.monaco-editor .view-lines span[class*="ced-"]');
			for (const el of candidates) {
				const content = window.getComputedStyle(el, '::before').getPropertyValue('content');
				if (content && content !== 'none' && content !== '""') {
					const text = content.replace(/^"|"$/g, '');
					if (text.includes(pattern)) return true;
				}
			}
			return false;
		}, expectedText);
	}

	// KEEP: fixtures must fit the viewport — Monaco puts only rendered lines in the DOM
	async getFileAnnotationGlyphs(): Promise<FileAnnotationGlyph[] | undefined> {
		return this.page.evaluate(() => {
			const editor = document.querySelector('.editor-group-container.active .monaco-editor');
			if (editor == null) return undefined;

			const texts = new Map<string, string>();
			for (const line of editor.querySelectorAll<HTMLElement>('.view-lines .view-line')) {
				texts.set(line.style.top, (line.textContent ?? '').replace(/\s/g, ' ').trimEnd());
			}

			const numbers = new Map<string, number>();
			for (const overlay of editor.querySelectorAll<HTMLElement>('.margin-view-overlays > div')) {
				const number = Number(overlay.querySelector('.line-numbers')?.textContent?.trim());
				if (Number.isInteger(number) && number > 0) {
					numbers.set(overlay.style.top, number);
				}
			}

			const glyphs: { lineNumber: number; line: string; decoration: string; fill: string }[] = [];
			for (const glyph of editor.querySelectorAll<HTMLElement>('.glyph-margin-widgets .cgmr[class*="ced-"]')) {
				let image = window.getComputedStyle(glyph).backgroundImage;
				// KEEP: the gutter icon is a percent-encoded SVG data URI, possibly encoded more than once
				for (let i = 0; i < 3 && image.includes('%'); i++) {
					try {
						image = decodeURIComponent(image);
					} catch {
						break;
					}
				}

				// KEEP: GitLens draws its file annotation glyphs as SVGs filled with an rgb() colour; skip other extensions' glyphs
				const fill = /fill='(rgb\(\d+,\d+,\d+\))'/.exec(image)?.[1];
				if (fill == null) continue;

				glyphs.push({
					lineNumber: numbers.get(glyph.style.top) ?? -1,
					line: texts.get(glyph.style.top) ?? `<no line at ${glyph.style.top}>`,
					decoration: [...glyph.classList].find(c => c.startsWith('ced-')) ?? '',
					fill: fill,
				});
			}

			return glyphs.sort((a, b) => a.lineNumber - b.lineNumber);
		});
	}

	editorTitleAction(label: string): Locator {
		// KEEP: Positron replaces `.editor-actions` with its own `.editor-action-bar`
		return this.page.locator(
			`.editor-group-container.active :is(.editor-actions, .editor-action-bar) [aria-label^="${label}"]`,
		);
	}

	// ============================================================================
	// Webviews
	// ============================================================================

	async reloadLaunchpad(signal?: AbortSignal): Promise<boolean> {
		const command = 'gitlens.views.launchpad.refresh';
		if (!(await this.waitForCommand(command, ShortTimeout))) return false;

		signal?.throwIfAborted();
		// KEEP: `runCommands` returns nothing — the command itself returns the account's Launchpad items
		await this.executeCommand('runCommands', { commands: [command] });
		return true;
	}

	async getRebaseWebview(): Promise<FrameLocator | null> {
		return this.getGitLensWebview('Interactive Rebase', 'customEditor');
	}

	async showSettingsAccount(timeout = MaxTimeout * 3): Promise<FrameLocator | null> {
		await this.executeCommand('gitlens.showSettingsPage!account');
		return this.getGitLensWebview('GitLens Settings', 'webviewPanel', timeout);
	}

	/**
	 * Get a webview frame locator within a specific parent.
	 * This avoids needing to know specific content inside the webview.
	 *
	 * @param parent - The parent locator to search within
	 * @param timeout - Timeout in ms
	 * @returns A FrameLocator for the webview content, or null if not found
	 */
	async getWebview(parent: Locator, timeout = MaxTimeout / 2): Promise<FrameLocator | null> {
		const startTime = Date.now();
		while (Date.now() - startTime < timeout) {
			const iframes = parent.locator('iframe');
			const count = await iframes.count();

			for (let i = 0; i < count; i++) {
				try {
					const outerFrame = iframes.nth(i).contentFrame();
					const activeFrame = outerFrame.locator('iframe#active-frame');
					if ((await activeFrame.count()) > 0) {
						return activeFrame.contentFrame();
					}
				} catch {
					continue;
				}
			}
			await this.page.waitForTimeout(ShortTimeout);
		}
		return null;
	}

	/**
	 * Find a GitLens webview by its title.
	 * VS Code renders webviews outside their logical containers, so we search all webviews
	 * and identify the correct one by:
	 * 1. The outer iframe src containing extensionId=eamodio.gitlens and purpose=webviewView/webviewPanel
	 * 2. The inner iframe#active-frame having the specified title attribute
	 *
	 * @param title - The title of the webview (e.g., "Graph", "Graph Details", "Timeline")
	 * @param purpose - The purpose of the webview (e.g., "webviewView", "webviewPanel")
	 * @param timeout - Timeout in ms
	 * @returns A FrameLocator for the matching webview content, or null if not found
	 */
	async getGitLensWebview(
		title: string,
		purpose: GitLensWebviewPurpose,
		timeout = MaxTimeout / 2,
	): Promise<FrameLocator | null> {
		let iterations = 0;
		let usePurpose = true;

		const startTime = Date.now();
		while (Date.now() - startTime < timeout) {
			// Find GitLens webview iframes
			const iframes = this.page.locator(
				purpose !== 'webviewView'
					? `iframe.webview[src*="extensionId=eamodio.gitlens"]`
					: usePurpose
						? `iframe.webview[src*="extensionId=eamodio.gitlens"][src*="purpose=${purpose}"]`
						: `iframe.webview[src*="extensionId=eamodio.gitlens"]:not([src*="purpose=webviewPanel"]):not([src*="purpose=customEditor"])`,
			);

			iterations++;
			const count = await iframes.count();
			if (count !== 0) {
				for (let i = 0; i < count; i++) {
					try {
						const outerFrame = iframes.nth(i).contentFrame();
						// CSS title*= is a substring match, so do a precise check on the actual
						// title attribute to avoid false positives (e.g. "Graph" matching both
						// "Commit Graph" and "Commit Graph Inspect")
						const activeFrame = outerFrame.locator(`iframe#active-frame[title*="${title}"]`);
						if ((await activeFrame.count()) > 0) {
							const actualTitle = await activeFrame.getAttribute('title');
							// Accept exact match or title with branch suffix, e.g. "Interactive Rebase (main)"
							if (
								actualTitle != null &&
								(actualTitle === title ||
									actualTitle.startsWith(`${title} (`) ||
									actualTitle.startsWith(`${title},`))
							) {
								return activeFrame.contentFrame();
							}
							// Substring matched but title doesn't match precisely — skip
							continue;
						}
					} catch {
						continue;
					}
				}
			}

			if (purpose === 'webviewView') {
				// HACK: a re-shown webview view can lose `purpose=` in its src (VS Code 1.147.0, seen on Patch) — alternate on every miss
				usePurpose = iterations % 2 === 0;
				if (count === 0) continue;
			}

			await this.page.waitForTimeout(ShortTimeout);
		}
		return null;
	}
}
