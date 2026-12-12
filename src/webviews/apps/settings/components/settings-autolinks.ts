import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase, linkBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import { IssuesCloudHostIntegrationId } from '@gitlens/integrations/constants.js';
import type { ConnectCloudIntegrationsCommandArgs } from '../../../../commands/cloudIntegrations.js';
import type { AutolinkConfig } from '../../../../config.js';
import { createCommandLink } from '../../../../system/commands.js';
import type { SubscriptionContextState } from '../../shared/contexts/subscription.js';
import { subscriptionContext } from '../../shared/contexts/subscription.js';
import type { SettingsActions } from '../actions.js';
import type { SettingsState } from '../state.js';
import { settingsStateContext } from '../state.js';
import '../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-settings-autolinks']: GlSettingsAutolinks;
	}
}

/**
 * The custom autolink rules editor plus the cloud-integration banner.
 *
 * Rules edit the `gitlens.autolinks` array — every committed edit rewrites the
 * whole array; deleting the last rule removes the key (legacy semantics).
 * A draft row only becomes a rule once one of its inputs commits a value.
 */
@customElement('gl-settings-autolinks')
export class GlSettingsAutolinks extends SignalWatcher(LitElement) {
	static override styles = [
		boxSizingBase,
		linkBase,
		css`
			:host {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-12);
			}

			.banner {
				display: flex;
				gap: var(--gl-space-8);
				align-items: flex-start;
				padding: var(--gl-space-10) var(--gl-space-12);
				font-size: 1.2rem;
				line-height: 1.5;
				color: var(--gl-color-feedback-info-fg);
				background-color: var(--gl-color-feedback-info-bg);
				border: var(--gl-border-width) solid var(--gl-color-feedback-info-border);
				border-radius: var(--gl-radius-md);
			}

			.banner code-icon {
				flex: none;
				margin-block-start: var(--gl-space-2);
			}

			.banner--connected {
				background-color: transparent;
				border-color: var(--gl-color-border-raised);
			}

			.rules {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-8);
			}

			.rule {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-8);
				align-items: center;
			}

			input[type='text'] {
				padding: var(--gl-space-6) var(--gl-space-8);
				font-family: var(--vscode-editor-font-family);
				font-size: 1.2rem;
				color: var(--vscode-input-foreground);
				background-color: var(--vscode-input-background);
				border: var(--gl-border-width) solid var(--vscode-input-border, transparent);
				border-radius: var(--gl-input-border-radius, 0.4rem);
			}

			input[type='text']:focus {
				${focusOutline}
			}

			/* The prefix field embeds its match-option toggles, so the prefix + its
  options read as one control (mirrors gl-search-input's field pattern) */
			.rule__prefix-field {
				--toggle-size: 2rem;

				position: relative;
				flex: none;
				width: 16rem;
			}

			.rule__prefix {
				width: 100%;

				/* Reserve room so typed text never runs under the toggles */
				padding-inline-end: calc(2 * var(--toggle-size) + var(--gl-space-2) + 2 * var(--gl-space-4));
			}

			/* KEEP: .rule__prefix is dir="ltr", so its padding resolves LTR while .rule__toggles follows the RTL chrome */
			:host(:dir(rtl)) .rule__prefix {
				padding-inline: calc(2 * var(--toggle-size) + var(--gl-space-2) + 2 * var(--gl-space-4))
					var(--gl-space-8);
			}

			.rule__url {
				flex: 1;
				min-width: 24rem;
			}

			.rule__toggles {
				position: absolute;
				inset-block: var(--gl-space-2);
				inset-inline-end: var(--gl-space-4);
				z-index: 1;
				display: inline-flex;
				gap: var(--gl-space-2);
				align-items: stretch;
			}

			.rule__toggle {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				min-width: var(--toggle-size);
				padding-inline: var(--gl-space-2);
				font-family: var(--vscode-editor-font-family);
				font-size: 1.1rem;
				line-height: 1;
				color: var(--vscode-descriptionForeground);
				cursor: pointer;
				background: transparent;
				border: var(--gl-border-width) solid transparent;
				border-radius: var(--gl-radius-sm);
			}

			.rule__toggle:hover {
				color: var(--color-foreground);
				background-color: var(--vscode-inputOption-hoverBackground);
			}

			.rule__toggle[aria-pressed='true'] {
				color: var(--vscode-inputOption-activeForeground);
				background-color: var(--vscode-inputOption-activeBackground);
				border-color: var(--vscode-inputOption-activeBorder);
			}

			.rule__toggle:focus-visible {
				${focusOutline}
			}

			.rule__delete {
				flex: none;
				padding: var(--gl-space-4);
				color: var(--vscode-descriptionForeground);
				cursor: pointer;
				background: transparent;
				border: none;
				border-radius: var(--gl-radius-sm);
			}

			.rule__delete:hover {
				color: var(--gl-color-action-quiet-fg);
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
				background-color: var(--gl-color-action-quiet-bg-hover);
			}

			.rule__delete:focus-visible {
				${focusOutline}
			}

			.rule__prefix--invalid,
			.rule__url--invalid {
				border-color: var(--vscode-inputValidation-errorBorder);
			}

			.rule__error {
				flex-basis: 100%;
				font-size: 1.1rem;
				line-height: 1.5;
				color: var(--gl-color-feedback-danger-quiet-fg);
			}

			.rule__error code {
				font-family: var(--vscode-editor-font-family);
				font-size: 1.05rem;
			}

			.hint {
				font-size: 1.15rem;
				line-height: 1.5;
				color: var(--vscode-descriptionForeground);
			}

			.hint code {
				font-family: var(--vscode-editor-font-family);
				font-size: 1.05rem;
			}

			gl-button {
				align-self: flex-start;
			}
		`,
	];

	@consume({ context: settingsStateContext })
	private _state!: SettingsState;

	@consume({ context: subscriptionContext, subscribe: true })
	private _subscription!: SubscriptionContextState;

	@property({ attribute: false })
	actions?: SettingsActions;

	@query('gl-button')
	private _addButton?: HTMLElement;

	/**
	 * A not-yet-confirmed rule shown after "Add autolink". It overlays its row
	 * until the config echo contains it, so the row (and any values typed since
	 * the last commit) never vanishes while a write is in flight — and a failed
	 * write keeps the typed rule on screen.
	 */
	@state()
	private _draft?: AutolinkConfig;

	/** Config index the draft was first written to; `undefined` until a commit persists it */
	private _draftIndex?: number;

	private get autolinks(): AutolinkConfig[] {
		return this._state.getSettingValue<AutolinkConfig[]>('autolinks') ?? [];
	}

	override willUpdate(): void {
		// Once the config echo matches the draft as last committed, the row can
		// render from config alone
		if (this._draft != null && this._draftIndex != null) {
			const persisted = this.autolinks[this._draftIndex];
			if (persisted != null && autolinksEqual(persisted, this._draft)) {
				this._draft = undefined;
				this._draftIndex = undefined;
			}
		}
	}

	private addDraftRule = (): void => {
		// Never discard an unconfirmed draft (it may be awaiting its config echo,
		// or its write failed) — just put focus back in its row
		if (this._draft == null) {
			this._draft = { prefix: '', url: '', alphanumeric: false, ignoreCase: false, title: null };
			this._draftIndex = undefined;
		}
		// Start the user in the draft row, not back at the button
		void this.updateComplete.then(() => {
			const index = Math.min(this.draftRowIndex ?? 0, this.autolinks.length);
			this.renderRoot.querySelector<HTMLInputElement>(`.rule[data-index="${index}"] .rule__prefix`)?.focus();
		});
	};

	private get draftRowIndex(): number | undefined {
		if (this._draft == null) return undefined;
		return this._draftIndex ?? this.autolinks.length;
	}

	private commitRule(index: number, prop: keyof AutolinkConfig, value: string | boolean): void {
		if (index === this.draftRowIndex) {
			const draft = { ...this._draft!, [prop]: value };
			this._draft = draft;
			// Only persist once the draft has real content — toggling an option on
			// an otherwise-empty row shouldn't create an empty rule
			if (!draft.prefix && !draft.url) return;

			this._draftIndex ??= this.autolinks.length;
			void this.actions?.applyAutolinkRule(this._draftIndex, draft);
			return;
		}

		void this.actions?.applyAutolinkChange(index, prop, value);
	}

	private removeRule(index: number): void {
		if (index === this.draftRowIndex) {
			const written = this._draftIndex;
			this._draft = undefined;
			this._draftIndex = undefined;
			if (written != null) {
				void this.actions?.removeAutolink(written);
			}
		} else {
			void this.actions?.removeAutolink(index);
		}

		// The focused delete button is destroyed with the row — land on the rule
		// above it (whose index is unaffected by the removal) instead of dropping
		// focus to <body> or jumping all the way down to the Add button; fall back
		// to Add when nothing precedes it.
		void this.updateComplete.then(() => {
			const prev =
				index > 0
					? this.renderRoot.querySelector<HTMLElement>(`.rule[data-index="${index - 1}"] .rule__delete`)
					: null;
			(prev ?? this._addButton)?.focus();
		});
	}

	private renderIntegrationsBanner() {
		// Wait for both services before rendering (like the integrations panel) —
		// the signed-out copy would flash misleadingly for signed-in users
		if (this._subscription.subscription.get() === undefined || this._state.cloudIntegrations.get() === undefined) {
			return nothing;
		}

		const hasAccount = this._subscription.hasAccount.get();
		const hasConnectedJira = this._state.hasConnectedJira.get();
		const hasConnectedLinear = this._state.hasConnectedLinear.get();

		if (hasConnectedJira && hasConnectedLinear) {
			return html`<p class="banner banner--connected">
				<code-icon icon="check" aria-hidden="true"></code-icon>
				<span
					>${l10n.t('Jira and Linear are connected — issue keys in commit messages link automatically.')}</span
				>
			</p>`;
		}

		const connectLink = (integration: IssuesCloudHostIntegrationId, label: string) =>
			html`<a
				href=${createCommandLink<ConnectCloudIntegrationsCommandArgs>(
					'gitlens.plus.cloudIntegrations.connect',
					{
						integrationIds: [integration],
						source: { source: 'settings', detail: { action: 'connect', integration: integration } },
					},
				)}
				>${label}</a
			>`;

		const jira = connectLink(IssuesCloudHostIntegrationId.Jira, 'Jira');
		const linear = connectLink(IssuesCloudHostIntegrationId.Linear, 'Linear');
		let message: unknown[];
		if (!hasConnectedJira && !hasConnectedLinear) {
			message = hasAccount
				? localizedContent(
						l10n.t('Connect {jira} or {linear} to automatically link issues in commit messages.'),
						{ jira: jira, linear: linear },
					)
				: localizedContent(
						l10n.t(
							'Sign up and connect {jira} or {linear} to automatically link issues in commit messages.',
						),
						{ jira: jira, linear: linear },
					);
		} else if (!hasConnectedJira) {
			message = hasAccount
				? localizedContent(l10n.t('Connect {jira} to automatically link issues in commit messages.'), {
						jira: jira,
					})
				: localizedContent(
						l10n.t('Sign up and connect {jira} to automatically link issues in commit messages.'),
						{ jira: jira },
					);
		} else {
			message = hasAccount
				? localizedContent(l10n.t('Connect {linear} to automatically link issues in commit messages.'), {
						linear: linear,
					})
				: localizedContent(
						l10n.t('Sign up and connect {linear} to automatically link issues in commit messages.'),
						{ linear: linear },
					);
		}

		return html`<p class="banner">
			<code-icon icon="info" aria-hidden="true"></code-icon>
			<span>${message}</span>
		</p>`;
	}

	private renderRule(autolink: AutolinkConfig, index: number) {
		// Validate against the row as currently rendered (the draft overlay is
		// already applied by `render()`), so errors track the latest value
		const invalid = validateRule(autolink);
		const prefixErrorId = `autolink-${index}-prefix-error`;
		const urlErrorId = `autolink-${index}-url-error`;
		// Name the row by its prefix (falling back to "New") rather than its
		// position, so deleting an earlier rule doesn't silently rename the rest
		const name = autolink.prefix?.trim() || l10n.t('New');

		// `ignoreCase: false` IS case-sensitive (the config semantics are inverted
		// from the label), so the Case-sensitive toggle is pressed when ignoreCase
		// is false and toggling simply flips the flag.
		const caseSensitive = !(autolink.ignoreCase ?? false);
		const alphanumeric = autolink.alphanumeric ?? false;

		return html`<div class="rule" data-index=${index}>
			<span class="rule__prefix-field">
				<input
					class="rule__prefix ${invalid.prefix ? 'rule__prefix--invalid' : ''}"
					type="text"
					dir="ltr"
					placeholder="TICKET-"
					spellcheck="false"
					aria-label=${l10n.t('{name} autolink prefix', { name: name })}
					aria-invalid=${invalid.prefix ? 'true' : 'false'}
					aria-describedby=${invalid.prefix ? prefixErrorId : nothing}
					.value=${autolink.prefix ?? ''}
					@blur=${(e: FocusEvent) => this.commitRule(index, 'prefix', (e.target as HTMLInputElement).value)}
				/>
				<span class="rule__toggles">
					<button
						type="button"
						class="rule__toggle"
						aria-pressed=${caseSensitive ? 'true' : 'false'}
						aria-label=${l10n.t('Case-sensitive')}
						title=${l10n.t('Case-sensitive matching')}
						@click=${() => this.commitRule(index, 'ignoreCase', caseSensitive)}
					>
						Aa
					</button>
					<button
						type="button"
						class="rule__toggle"
						aria-pressed=${alphanumeric ? 'true' : 'false'}
						aria-label=${l10n.t('Alphanumeric')}
						title=${l10n.t('Match alphanumeric references')}
						@click=${() => this.commitRule(index, 'alphanumeric', !alphanumeric)}
					>
						a1
					</button>
				</span>
			</span>
			<input
				class="rule__url ${invalid.url ? 'rule__url--invalid' : ''}"
				type="text"
				dir="ltr"
				placeholder="https://example.com/TICKET?q=&lt;num&gt;"
				spellcheck="false"
				aria-label=${l10n.t('{name} autolink URL', { name: name })}
				aria-invalid=${invalid.url ? 'true' : 'false'}
				aria-describedby=${invalid.url ? urlErrorId : nothing}
				.value=${autolink.url ?? ''}
				@blur=${(e: FocusEvent) => this.commitRule(index, 'url', (e.target as HTMLInputElement).value)}
			/>
			<button
				type="button"
				class="rule__delete"
				aria-label=${l10n.t('Delete {name} autolink', { name: name })}
				title=${l10n.t('Delete autolink')}
				@click=${() => this.removeRule(index)}
			>
				<code-icon icon="close" aria-hidden="true"></code-icon>
			</button>
			${
				invalid.prefix
					? html`<span id=${prefixErrorId} class="rule__error"
							>${l10n.t('Add a prefix to match, e.g. TICKET-')}</span
						>`
					: nothing
			}
			${
				invalid.url
					? html`<span id=${urlErrorId} class="rule__error"
							>${localizedContent(l10n.t('Add {token} to the URL so the reference value is linked.'), {
								token: html`<code dir="ltr">&lt;num&gt;</code>`,
							})}</span
						>`
					: nothing
			}
		</div>`;
	}

	override render(): unknown {
		// The draft overlays the row it was written to (or appends when not yet
		// written) so an in-flight or failed write can't blank the user's input
		const rows = [...this.autolinks];
		const draftIndex = this.draftRowIndex;
		if (this._draft != null && draftIndex != null) {
			rows[Math.min(draftIndex, rows.length)] = this._draft;
		}

		return html`${this.renderIntegrationsBanner()}
			<div class="rules">${rows.map((a, i) => this.renderRule(a, i))}</div>
			<p class="hint">
				${localizedContent(
					l10n.t(
						'Matches prefixes that are followed by a reference value within commit messages. The URL must contain a {token} for the reference value to be included in the link.',
					),
					{ token: html`<code dir="ltr">&lt;num&gt;</code>` },
				)}
			</p>
			<gl-button appearance="secondary" @click=${this.addDraftRule}>
				<code-icon icon="add" slot="prefix" aria-hidden="true"></code-icon>
				${l10n.t('Add autolink')}
			</gl-button>`;
	}
}

function autolinksEqual(a: AutolinkConfig, b: AutolinkConfig): boolean {
	return (
		a.prefix === b.prefix &&
		a.url === b.url &&
		(a.alphanumeric ?? false) === (b.alphanumeric ?? false) &&
		(a.ignoreCase ?? false) === (b.ignoreCase ?? false)
	);
}

/**
 * Flags fields that would make a rule silently non-functional once saved. Only
 * "real" rules (those the user has started building) are flagged — an entirely
 * empty draft row is never invalid.
 */
function validateRule(autolink: AutolinkConfig): { prefix: boolean; url: boolean } {
	const prefix = autolink.prefix ?? '';
	const url = autolink.url ?? '';

	const isRealRule = prefix.length > 0 || url.length > 0;
	return {
		// A URL with no `<num>` token can never link the reference value
		url: isRealRule && !url.includes('<num>'),
		// A rule with a URL but no prefix has nothing to match against
		prefix: url.length > 0 && prefix.length === 0,
	};
}
