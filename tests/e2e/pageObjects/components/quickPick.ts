import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { MaxTimeout, ShortTimeout } from '../../timeouts.js';
import type { VSCodePage } from '../vscodePage.js';

// SEE: Windsurf 3.14.30819 ("Devin", Code 1.141.2) adds a second, never-shown `.quick-input-widget.webapp-quick-input-widget`
// (`style="display: none"`, empty list) beside the real quick input once one first opens — a DOM dump of the workbench
// after Ctrl+Shift+P shows both; Windsurf 1.9566 (Code 1.108.2) and VS Code 1.147 have only the real one.
export const quickInputSelector = '.quick-input-widget:not(.webapp-quick-input-widget)';

const QuickPickItemSelector = '.quick-input-list-entry';

/** Labels of the directive items a step falls back to while it has nothing real to offer. */
const DirectiveItemPattern = /^(?:Back|Cancel)$/;

// KEEP: a step's title shows before its items load — a step matched by title alone isn't ready while this is up
const LoadingPlaceholder = 'Loading...';

/** Represents a wizard step identified by title and/or placeholder */
export type Step = { title?: RegExp; placeholder?: RegExp };

type StepState = { title: string; placeholder: string | null; value: string };

/**
 * Component for VS Code Quick Pick / Quick Input interactions.
 * Handles both command palette operations and wizard-style multi-step pickers.
 */
export class QuickPick {
	private readonly container: Locator;

	constructor(
		private readonly vscode: VSCodePage,
		private readonly page: Page,
	) {
		this.container = page.locator(quickInputSelector);
	}

	// ============================================================================
	// Locators
	// ============================================================================

	/** Get the quick pick container */
	get locator(): Locator {
		return this.container;
	}

	/** Get the input field */
	get input(): Locator {
		return this.container.locator('input');
	}

	/** Get the title element */
	get title(): Locator {
		return this.container.locator('.quick-input-title');
	}

	/** Get the results list rows */
	get results(): Locator {
		return this.container.locator('.quick-input-list .quick-input-list-row');
	}

	get activeItem(): Locator {
		return this.container.locator('.quick-input-list .monaco-list-row.focused');
	}

	item(text: string | RegExp): Locator {
		// KEEP: match one shown line (label with description, or detail) — a recycled row hides the detail of the item it held before
		const line = this.page.locator('.quick-input-list-row').filter({ hasText: text, visible: true });
		return this.container.locator(QuickPickItemSelector).filter({ has: line });
	}

	// ============================================================================
	// Visibility & State
	// ============================================================================

	// KEEP: strict — a pattern that matches several rows has to fail, not pick one
	async getVisibleItem(text: string | RegExp): Promise<Locator> {
		const item = this.item(text);
		await expect(item).toBeVisible({ timeout: MaxTimeout });
		return item;
	}

	/** Get all visible item labels for debugging */
	async getVisibleItems(timeout = MaxTimeout): Promise<string[]> {
		const items = this.container.locator(QuickPickItemSelector).filter({ visible: true });
		await expect(items).not.toHaveCount(0, { timeout: timeout });
		// KEEP: inner text, not text content — a recycled row hides the detail of the item it held before
		return (await items.allInnerTexts()).map(t => t.replace(/\n+/g, ' '));
	}

	/** Check if the quick pick is visible */
	async isVisible(): Promise<boolean> {
		return this.container.isVisible();
	}

	/** Wait for the quick pick to be visible */
	async waitForVisible(timeout = MaxTimeout): Promise<void> {
		await this.container.waitFor({ state: 'visible', timeout: timeout });
	}

	/** Wait for the quick pick to be hidden */
	async waitForHidden(timeout = MaxTimeout): Promise<void> {
		await this.container.waitFor({ state: 'hidden', timeout: timeout });
	}

	/** Wait for a specific placeholder text */
	async waitForPlaceholder(placeholder: string | RegExp, timeout = MaxTimeout): Promise<void> {
		await expect(this.input).toHaveAttribute('placeholder', placeholder, { timeout: timeout });
	}

	/** Wait for a specific title text */
	async waitForTitle(title: string | RegExp, timeout = MaxTimeout): Promise<void> {
		await expect(this.title).toHaveText(title, { timeout: timeout });
	}

	/** Get the current placeholder text */
	async getPlaceholder(): Promise<string | null> {
		return this.input.getAttribute('placeholder');
	}

	/** Get the current title text */
	async getTitle(): Promise<string | null> {
		return this.title.textContent();
	}

	/** Check if title matches a pattern */
	async hasTitle(title: string | RegExp): Promise<boolean> {
		const currentTitle = await this.getTitle();
		if (currentTitle === null) return false;
		if (typeof title === 'string') {
			return currentTitle.includes(title);
		}
		return title.test(currentTitle);
	}

	/** Count the number of visible items */
	async countItems(): Promise<number> {
		return this.results.count();
	}

	// ============================================================================
	// Quick Pick Operations
	// ============================================================================

	/** Close the quick pick */
	async close(): Promise<void> {
		if (await this.isVisible()) {
			await this.page.keyboard.press('Escape');
			await this.waitForHidden();
		}
	}

	/** Cancel/close the quick pick - presses Escape until fully closed */
	async cancel(): Promise<void> {
		await expect(async () => {
			if (await this.isVisible()) {
				await this.page.keyboard.press('Escape');
			}
			await expect(this.container).toBeHidden({ timeout: ShortTimeout });
		}).toPass({ timeout: MaxTimeout });
	}

	/** Type text into the input field */
	async enterText(text: string): Promise<void> {
		await this.input.fill(text);
	}

	/** Type text and submit */
	async enterTextAndSubmit(text: string): Promise<void> {
		await this.enterText(text);
		await this.submit();
	}

	/** Type text and wait for items to appear */
	async enterTextAndWaitForItems(text: string, timeout = MaxTimeout): Promise<void> {
		await this.input.fill(text);
		await this.waitForItems(timeout);
	}

	async goBack(): Promise<void> {
		const before = await this.getStepState();
		await this.vscode.executeCommand('workbench.action.quickInputBack');
		await expect
			.poll(() => this.getStepState(), {
				message: `Back changes the step (from ${JSON.stringify(before)})`,
				timeout: MaxTimeout,
			})
			.not.toEqual(before);
	}

	// KEEP: one read — separate reads can pair the previous step's placeholder with the next step's title
	private getStepState(): Promise<StepState> {
		return this.container.evaluate(el => {
			const input = el.querySelector('input');
			return {
				title: el.querySelector('.quick-input-title')?.textContent?.replace(/\s+/g, ' ') ?? '',
				placeholder: input?.getAttribute('placeholder') ?? null,
				value: input?.value ?? '',
			};
		});
	}

	/**
	 * Navigate back and verify we reach the expected previous step
	 */
	async goBackAndWaitForStep(expectedStep: Step): Promise<void> {
		await this.goBack();
		await this.waitForStep(expectedStep);
	}

	/**
	 * Navigate back and verify we reach one of the expected previous steps.
	 * Useful when the previous step could be one of several options.
	 * @returns The index of the matched step in the array
	 */
	async goBackAndWaitForAnyStep(steps: Step[]): Promise<number> {
		await this.goBack();
		return this.waitForAnyStep(steps);
	}

	/** Select an item by its label */
	async selectItem(label: string | RegExp): Promise<void> {
		const item = await this.getVisibleItem(label);

		// KEEP: the top-left corner — the row's middle opens a tooltip
		await item.click({ position: { x: 1, y: 1 } });
	}

	/**
	 * Select an item in a possible multi-select quick pick (VS Code will automatically use a single-select if there is only 1 item)
	 */
	async selectItemMulti(itemLabel: string | RegExp): Promise<void> {
		// Check if we actually toggled the item — otherwise assume this is a single select and just click it
		const toggled = await this.toggleItemSelection(itemLabel, true);
		if (toggled) {
			await this.submit();
		}
	}

	async isToggleChecked(itemLabel: string | RegExp): Promise<boolean> {
		const item = await this.getVisibleItem(itemLabel);
		return (await item.locator('.codicon-gitlens-checkbox-checked').count()) > 0;
	}

	async toggleItemSelection(itemLabel: string | RegExp, clickIfSingleSelect: boolean): Promise<boolean> {
		const item = await this.getVisibleItem(itemLabel);
		await item.focus();

		if (await item.locator('.monaco-checkbox[role=checkbox]').count()) {
			await item.check();
			return true;
		}

		if (clickIfSingleSelect) {
			// KEEP: the top-left corner — the row's middle opens a tooltip
			await item.click({ position: { x: 1, y: 1 } });
		}
		return false;
	}

	/** Submit the current input (press Enter) */
	async submit(): Promise<void> {
		await this.page.keyboard.press('Enter');
	}

	/**
	 * Wait for any of the given steps (by title and/or placeholder) and return the index of the one found.
	 * Useful when the step could be one of several options (e.g., repo picker or subcommand).
	 * @returns The index of the matched step in the array
	 */
	async waitForAnyStep(steps: Step[], timeout = MaxTimeout): Promise<number> {
		let index = -1;
		await expect
			.poll(
				async () => {
					const state = await this.getStepState();
					index = steps.findIndex(s => matchesStep(s, state));
					return index === -1 ? state : undefined;
				},
				{
					message: `Expected step: ${steps
						.map(s => `{title: ${s.title}, placeholder: ${s.placeholder}}`)
						.join(' or ')}`,
					timeout: timeout,
				},
			)
			.toBeUndefined();
		return index;
	}

	/**
	 * Wait for a step identified by title and/or placeholder patterns
	 */
	async waitForStep(step: Step, timeout = MaxTimeout): Promise<void> {
		await this.waitForAnyStep([step], timeout);
	}

	/** Wait for items to appear */
	async waitForItems(timeout = MaxTimeout): Promise<void> {
		try {
			await expect(this.container.locator(QuickPickItemSelector).filter({ visible: true })).not.toHaveCount(0, {
				timeout: timeout,
			});
		} catch (ex) {
			const placeholder = await this.getPlaceholder();
			const title = await this.getTitle();
			console.error(`[QWTEST] waitForItems failed. Title: ${title}, Placeholder: ${placeholder}`);
			throw ex;
		}
	}

	// KEEP: call between typing and submitting on a step that resolves a typed value — until then Enter accepts the
	// pre-selected `Back`, and `waitForItems` returns at once
	async waitForResolvedItems(timeout = MaxTimeout): Promise<string[]> {
		const placeholder = (await this.getPlaceholder())?.trim();

		let resolved: string[] = [];
		await expect
			.poll(
				async () => {
					const items = (await this.getVisibleItems(timeout)).map(i => i.trim());
					resolved = items.filter(i => !DirectiveItemPattern.test(i) && i !== placeholder);
					return resolved.length !== 0 || (placeholder != null && items.includes(placeholder));
				},
				{ message: 'The step resolves the typed value', timeout: timeout },
			)
			.toBe(true);

		if (!resolved.length) {
			throw new Error(
				`The step rejected the typed value — it offers only its placeholder back ("${placeholder}")`,
			);
		}
		return resolved;
	}
}

function matchesStep(step: Step, state: StepState): boolean {
	if (step.title != null && !step.title.test(state.title)) return false;
	if (step.placeholder == null) return state.placeholder !== LoadingPlaceholder;

	return state.placeholder != null && step.placeholder.test(state.placeholder);
}
