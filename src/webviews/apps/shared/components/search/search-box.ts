import * as l10n from '@vscode/l10n';
import type { TemplateResult } from 'lit';
import { css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { when } from 'lit/directives/when.js';
import type { Disposable } from 'vscode';
import { isMac } from '@env/platform.js';
import { GlElement } from '@gitlens/components/components/element.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { SearchQuery } from '@gitlens/git/models/search.js';
import { DOM } from '@gitlens/utils/dom.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { GraphSearchRelaxation } from '../../../../plus/graph/protocol.js';
import type { AppState } from '../../../plus/graph/context.js';
import type { GlSearchInput, SearchModeChangeEventDetail, SearchNavigationEventDetail } from './search-input.js';
import '../button.js';
import '../actions/action-nav.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/tooltip.js';
import './search-input.js';

export type { SearchModeChangeEventDetail, SearchNavigationEventDetail };

declare global {
	interface HTMLElementTagNameMap {
		'gl-search-box': GlSearchBox;
	}

	interface GlobalEventHandlersEventMap {
		'gl-search-openinview': CustomEvent<void>;
		'gl-search-pause': CustomEvent<void>;
		'gl-search-resume': CustomEvent<void>;
		'gl-search-exit': CustomEvent<void>;
	}
}

@customElement('gl-search-box')
export class GlSearchBox extends GlElement {
	static override styles = css`
		:host {
			position: relative;
			display: inline-flex;
			flex: 1 100 auto;
			flex-direction: row;
			gap: var(--gl-space-8);
			align-items: center;
			min-width: 16rem;
			color: var(--color-foreground);
		}

		:host(:focus) {
			outline: 0;
		}

		.search-navigation {
			display: inline-flex;
			flex-direction: row;
			gap: 0.3rem;
			align-items: center;
			color: var(--color-foreground);
		}

		.search-navigation:focus {
			outline: 0;
		}

		.search-navigation action-nav {
			display: contents;
		}

		.count {
			flex: 0 1 auto;
			min-width: 0;
			max-width: 12ch;
			margin-inline-end: var(--gl-space-4);
			overflow: hidden;
			text-overflow: ellipsis;
			font-size: var(--gl-font-md);
			white-space: nowrap;
		}

		.count.error {
			color: var(--gl-color-feedback-danger-quiet-fg);
		}

		.button {
			width: 2.4rem;
			height: 2.4rem;
			padding: 0;
			color: inherit;
			text-align: center;
			background: none;
			border: none;
			border-radius: var(--gl-radius-sm);
		}

		.button[disabled] {
			color: var(--vscode-disabledForeground);
		}

		.button:focus {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: -1px;
			background-color: var(--gl-color-action-quiet-bg-active);
		}

		.button:not([disabled]) {
			cursor: pointer;
		}

		.button:hover:not([disabled]) {
			color: var(--gl-color-action-quiet-fg);
			background-color: var(--gl-color-action-quiet-bg-hover);
		}

		/* High-contrast hover cue; toolbar.hoverOutline is unset outside HC. Not while focused, so the focus ring wins */
		.button:hover:not([disabled], :focus) {
			outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
			outline-offset: -1px;
		}

		.button > code-icon[icon='arrow-up'] {
			transform: translateX(-0.1rem);
		}

		@keyframes bounce-up {
			0%,
			100% {
				transform: translateY(0) translateX(-0.1rem);
			}

			50% {
				transform: translateY(-0.3rem) translateX(-0.1rem);
			}
		}

		@keyframes bounce-down {
			0%,
			100% {
				transform: translateY(0);
			}

			50% {
				transform: translateY(0.3rem);
			}
		}

		.button.navigating > code-icon[icon='arrow-up'] {
			animation: bounce-up 0.6s var(--gl-ease-in-out) 0.15s infinite;
		}

		.button.navigating > code-icon[icon='arrow-down'] {
			animation: bounce-down 0.6s var(--gl-ease-in-out) 0.15s infinite;
		}

		.sr-hidden {
			color: var(--gl-color-feedback-danger-quiet-fg);
		}

		.sr-only {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			white-space: nowrap;
			clip-path: inset(50%);
		}

		.search-button {
			position: relative;
		}

		.search-button__spinner {
			display: block;
		}

		.search-button__stop {
			display: none;
		}

		.search-button:hover .search-button__spinner,
		.search-button:focus-within .search-button__spinner {
			display: none;
		}

		.search-button:hover .search-button__stop,
		.search-button:focus-within .search-button__stop {
			display: block;
		}
	`;

	@query('gl-search-input') searchInput!: GlSearchInput;

	@property({ type: Boolean }) aiAllowed = true;
	@property({ type: String }) errorMessage = '';
	/** Renders {@link errorMessage} in calm/info styling instead of error/red — a ref name that's
	 *  merely incomplete mid-typing (`reason === 'invalidRef'`), not a real error. */
	@property({ type: Boolean }) errorCalm = false;
	/** The active search's pattern failed to compile as regex and matched literally instead — dims the
	 *  regex toggle (still checked) rather than flipping it off. */
	@property({ type: Boolean }) fallbackActive = false;
	@property({ type: String }) fallbackDetail = '';
	/** The settled (non-partial) search used the literal fallback and found nothing — offers a
	 *  "Match literally" action in the message area instead of a bare zero-results count. */
	@property({ type: Boolean }) showFallbackHelper = false;
	@property({ type: Array }) relaxations: GraphSearchRelaxation[] = [];
	/** The settled (non-partial) NL search found nothing but has counted relaxation offers — renders
	 *  them as calm inline chips instead of a bare zero-results count. */
	@property({ type: Boolean }) showRelaxationsHelper = false;
	/** The active error is an unavailable-AI NL failure — offers a "Search as text instead" action. */
	@property({ type: Boolean }) showSearchAsTextHelper = false;
	@property({ type: Boolean }) filter = false;
	@property({ type: Boolean }) matchAll = false;
	@property({ type: Boolean }) matchCase = false;
	@property({ type: Boolean }) matchRegex = true;
	@property({ type: Boolean }) matchWholeWord = false;
	@property({ type: Boolean }) naturalLanguage = false;
	@property({ type: String }) navigating: AppState['navigating'] = false;
	@property({ type: Boolean }) resultHidden = false;
	@property({ type: Boolean }) resultsHasMore = false;
	@property({ type: Boolean }) resultsLoaded = false;
	@property({ type: Boolean }) searching = false;
	@property({ type: Boolean }) showAutocompleteOnFocus = true;
	@property({ type: Boolean, reflect: true }) compact = false;
	@property({ type: Number }) step = 0;
	@property({ type: Number }) total = 0;
	@property({ type: Boolean }) valid = false;
	@property({ type: String })
	get value() {
		return this._value;
	}
	set value(value: string) {
		if (this._value !== undefined) return;

		this._value = value;
	}

	@state() private _value!: string;

	private get hasResults(): boolean {
		return this.total >= 1;
	}

	private get isAtFirstResult(): boolean {
		return this.step <= 1;
	}

	private get isAtLastResult(): boolean {
		// At last result if step equals total AND there are no more results to load
		return this.step >= this.total && !this.resultsHasMore;
	}

	private _disposable: Disposable | undefined;

	override connectedCallback(): void {
		super.connectedCallback?.();

		this._disposable = DOM.on(window, 'keydown', e => this.handleShortcutKeys(e));
	}

	override disconnectedCallback(): void {
		super.disconnectedCallback?.();

		this._disposable?.dispose();
	}

	override focus(options?: FocusOptions): void {
		this.searchInput?.focus(options);
	}

	navigate(direction: SearchNavigationEventDetail['direction']): void {
		this.emit('gl-search-navigate', { direction: direction });
	}

	logSearch(query: SearchQuery, options?: { store?: boolean }): void {
		void this.searchInput?.logSearch(query, options);
	}

	setSearchQuery(query: string): void {
		this._value = query;
	}

	/**
	 * Updates the search query from an external source (e.g., extension host).
	 * This will update all search properties without triggering a new search.
	 */
	setExternalSearchQuery(search: SearchQuery): void {
		this._value = search.query;
		this.filter = search.filter ?? true;
		this.matchAll = search.matchAll ?? false;
		this.matchCase = search.matchCase ?? false;
		this.matchRegex = search.matchRegex ?? true;
		this.matchWholeWord = search.matchWholeWord ?? false;
		this.naturalLanguage = Boolean(search.naturalLanguage);
		this.searchInput?.setExternalSearchQuery(search);
	}

	/** Restores only the filter toggle — see `search-input`'s `setExternalFilter` for why this must
	 *  never carry the query text. */
	setExternalFilter(filter: boolean): void {
		this.filter = filter;
		this.searchInput?.setExternalFilter(filter);
	}

	async pickAuthors(): Promise<void> {
		await this.searchInput?.pickAuthors();
	}

	async pickRefs(): Promise<void> {
		await this.searchInput?.pickRefs();
	}

	async pickFiles(): Promise<void> {
		await this.searchInput?.pickFiles();
	}

	insertSearchOperator(operator: string): void {
		this.searchInput?.insertSearchOperator(operator);
	}

	private handleShortcutKeys(e: KeyboardEvent) {
		if (e.defaultPrevented || e.altKey || this.inert) return;

		if ((e.key === 'F3' && !e.ctrlKey && !e.metaKey) || (e.key === 'g' && e.metaKey && !e.ctrlKey && isMac)) {
			e.preventDefault();
			e.stopImmediatePropagation();

			this.navigate(e.shiftKey ? 'previous' : 'next');

			return;
		}

		if (e.key === 'f' && ((e.metaKey && !e.ctrlKey && isMac) || (e.ctrlKey && !isMac))) {
			e.preventDefault();
			e.stopImmediatePropagation();

			this.focus();
		}
	}

	private handlePrevious(e: MouseEvent) {
		e.stopImmediatePropagation();
		this.navigate(e.shiftKey ? 'first' : 'previous');
	}

	private handleNext(e: MouseEvent) {
		e.stopImmediatePropagation();
		this.navigate(e.shiftKey ? 'last' : 'next');
	}

	private handleOpenInView(e: Event) {
		e.stopImmediatePropagation();
		this.emit('gl-search-openinview');
	}

	private handleCancel(e: Event) {
		e.preventDefault();
		e.stopPropagation();
		// Preserve results (pause) when we have results worth keeping;
		// hard cancel when there are no results (e.g., error state, still waiting)
		this.emit('gl-search-cancel', { preserveResults: this.total > 0 });
	}

	/** The optional stop (while searching) / resume (while paused) button that leads the roving navigation group. */
	private get progressButton() {
		if (this.searching) {
			return html`<gl-button
				class="search-button"
				appearance="toolbar"
				tooltip=${l10n.t('Stop Searching')}
				@click="${this.handleCancel}"
			>
				<code-icon class="search-button__spinner" icon="loading" modifier="spin"></code-icon>
				<code-icon class="search-button__stop" icon="stop-circle"></code-icon>
			</gl-button>`;
		}

		// Show play button when search is paused with more results
		if (!this.searching && this.resultsHasMore) {
			return html`<gl-button
				class="search-button"
				appearance="toolbar"
				tooltip=${l10n.t('Resume Search')}
				@click="${() => this.emit('gl-search-resume')}"
			>
				<code-icon icon="play-circle"></code-icon>
			</gl-button>`;
		}

		return nothing;
	}

	/** The non-focusable results count, rendered OUTSIDE the roving navigation group. */
	private get resultsCount() {
		// Determine the display state based on searching and results
		const hasResults = this.total > 0;
		const isSearching = this.searching;
		const isComplete = this.resultsLoaded && !isSearching;
		const hasNoSearch = !this.resultsLoaded && !isSearching;

		// Build the count display
		let countText: TemplateResult;
		let tooltip: string | TemplateResult = '';

		if (hasResults) {
			// We have results - show count (whether searching or complete)
			const totalFormatted = this.resultsHasMore
				? formatPlural(l10n.t('{0, plural, one{{0}+ result} other{{0}+ results}}'), [this.total])
				: formatPlural(l10n.t('{0, plural, one{{0} result} other{{0} results}}'), [this.total]);
			const total = `${this.total}${this.resultsHasMore ? '+' : ''}`;

			if (this.resultHidden) {
				tooltip = html`${l10n.t('This result is hidden or unable to be shown on the Commit Graph')}`;
			} else {
				tooltip = this.resultsHasMore
					? formatPlural(l10n.t('{0, plural, one{{0}+ result found} other{{0}+ results found}}'), [
							this.total,
						])
					: formatPlural(l10n.t('{0, plural, one{{0} result found} other{{0} results found}}'), [this.total]);
			}

			countText = html`<span class="${ifDefined(this.resultHidden ? 'sr-hidden' : '')}"
				>${localizedContent(l10n.t('{current} of {total}'), { current: html`<span aria-current="step">${this.step}</span>`, total: html`<span>${total}</span>` })}<span
					class="sr-only"
				>
					${totalFormatted}</span
				></span
			>`;
		} else if (isComplete) {
			// Search is complete with 0 results found
			const totalFormatted = l10n.t('No results');
			tooltip = l10n.t('No results found');
			countText = html`<span>${totalFormatted}</span>`;
		} else if (hasNoSearch) {
			// No search initiated yet
			countText = html`<span>${l10n.t('No results')}</span>`;
		} else {
			// Searching with no results received yet - show blank
			countText = html`<span></span>`;
		}

		return html`<gl-tooltip
			placement="top"
			?disabled="${!tooltip}"
			class="count${!hasResults && this.valid && isComplete ? ' error' : ''}"
			>${countText}<span slot="content">${tooltip}</span></gl-tooltip
		>`;
	}

	override render(): unknown {
		return html`<gl-search-input
				id="search-input"
				exportparts="search: search"
				?aiAllowed="${this.aiAllowed}"
				.errorMessage="${this.errorMessage}"
				?errorCalm="${this.errorCalm}"
				?fallbackActive="${this.fallbackActive}"
				.fallbackDetail="${this.fallbackDetail}"
				?showFallbackHelper="${this.showFallbackHelper}"
				.relaxations="${this.relaxations}"
				?showRelaxationsHelper="${this.showRelaxationsHelper}"
				?showSearchAsTextHelper="${this.showSearchAsTextHelper}"
				?filter=${this.filter}
				?matchAll="${this.matchAll}"
				?matchCase="${this.matchCase}"
				?matchRegex="${this.matchRegex}"
				?matchWholeWord="${this.matchWholeWord}"
				?naturalLanguage="${this.naturalLanguage}"
				?searching="${this.searching}"
				?showAutocompleteOnFocus="${this.showAutocompleteOnFocus}"
				?compact=${this.compact}
				?hasMoreResults="${this.resultsHasMore}"
				.value="${this._value ?? ''}"
				@gl-search-navigate="${(e: CustomEvent<SearchNavigationEventDetail>) => {
					e.stopImmediatePropagation();
					this.navigate(e.detail.direction);
				}}"
				@gl-search-resume="${(e: Event) => {
					e.stopImmediatePropagation();
					this.emit('gl-search-resume');
				}}"
				@gl-search-pause="${(e: Event) => {
					e.stopImmediatePropagation();
					this.emit('gl-search-pause');
				}}"
				@gl-search-exit="${(e: Event) => {
					e.stopImmediatePropagation();
					this.emit('gl-search-exit');
				}}"
			></gl-search-input>
			${when(
				this.resultsLoaded || this.searching,
				() =>
					html`<div class="search-navigation">
						${this.resultsCount}
						<action-nav role="toolbar" aria-label=${l10n.t('Search navigation')}>
							${this.progressButton}
							<gl-tooltip>
								<button
									type="button"
									class="button ${this.navigating === 'previous' ? 'navigating' : ''}"
									?disabled="${!this.hasResults || this.isAtFirstResult}"
									@click="${this.handlePrevious}"
								>
									<code-icon
										icon="arrow-up"
										aria-label=${l10n.t('Previous Match (Shift+Enter)\nFirst Match (Shift+Click)')}
									></code-icon>
								</button>
								<span slot="content"
									>${l10n.t('Previous Match (Shift+Enter)')}<br />${l10n.t('First Match (Shift+Click)')}</span
								>
							</gl-tooltip>
							<gl-tooltip>
								<button
									type="button"
									class="button ${this.navigating === 'next' ? 'navigating' : ''}"
									?disabled="${!this.hasResults || this.isAtLastResult}"
									@click="${this.handleNext}"
								>
									<code-icon
										icon="arrow-down"
										aria-label=${l10n.t('Next Match (Enter)\nLast Match (Shift+Click)')}
									></code-icon>
								</button>
								<span slot="content"
									>${l10n.t('Next Match (Enter)')}<br />${l10n.t('Last Match (Shift+Click)')}</span
								>
							</gl-tooltip>
							${
								this.compact
									? nothing
									: html`<gl-tooltip content=${l10n.t('Show Results in Side Bar')}>
											<button
												type="button"
												class="button"
												?disabled="${!this.hasResults}"
												@click="${this.handleOpenInView}"
											>
												<code-icon
													icon="link-external"
													aria-label=${l10n.t('Show Results in Side Bar')}
												></code-icon>
											</button>
										</gl-tooltip>`
							}
						</action-nav>
					</div>`,
			)}`;
	}
}
