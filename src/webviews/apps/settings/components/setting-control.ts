import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase, linkBase } from '@gitlens/components/components/styles/lit/base.css.js';
import type { OnboardingKeys } from '../../../../constants.onboarding.js';
import { linkify } from '../../shared/components/linkify.js';
import type { OnboardingDismissals } from '../../shared/contexts/onboardingDismissals.js';
import { onboardingDismissalsContext } from '../../shared/contexts/onboardingDismissals.js';
import type { SettingsActions } from '../actions.js';
import type { CheckDescriptor, NumberDescriptor, SettingDescriptor } from '../model.js';
import { evaluateStateExpression } from '../model.js';
import type { SettingsState } from '../state.js';
import { settingsStateContext } from '../state.js';
import './format-input.js';
import './settings-account.js';
import './settings-agents.js';
import './settings-ai.js';
import './settings-autolinks.js';
import './settings-hidden-refs.js';
import './settings-integrations.js';
import './settings-notifications.js';
import './settings-remotes.js';
import './settings-scm-views.js';
import './settings-setup.js';
import '../../shared/components/button.js';
import '../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';
import '../../shared/components/segmented/segmented.js';
import '../../shared/components/select/select.js';
import '../../shared/components/slider/slider.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-setting-control']: GlSettingControl;
	}
}

/**
 * Renders one setting descriptor — dispatches on `kind`, binds the current
 * config value, evaluates visibility/enablement expressions, and routes
 * changes through `SettingsActions` (apply-on-interaction, text on commit).
 */
@customElement('gl-setting-control')
export class GlSettingControl extends SignalWatcher(LitElement) {
	static override styles = [
		boxSizingBase,
		linkBase,
		css`
			:host {
				display: block;
			}

			:host([hidden]) {
				display: none;
			}

			:host([indent]) {
				margin-inline-start: 2.6rem;
			}

			:host([highlighted]) {
				outline: 2px solid transparent;
				background-color: color-mix(
					in srgb,
					var(--vscode-editor-findMatchHighlightBackground, #ea5c0055) 60%,
					transparent
				);
				border-radius: var(--gl-radius-sm);
			}

			.control {
				display: flex;
				flex-direction: column;
				gap: 0.7rem;
			}

			.control--disabled {
				opacity: 0.5;
			}

			.row {
				display: flex;
				flex-wrap: wrap;
				gap: 1.4rem;
				align-items: center;
			}

			.row__label {
				font-size: 1.25rem;
				color: var(--color-foreground);
			}

			.label {
				font-size: 1.25rem;
				font-weight: var(--gl-font-weight-semibold);
				color: var(--color-foreground);
			}

			.hint {
				display: flex;
				gap: 0.5rem;
				align-items: flex-start;
				font-size: 1.15rem;
				line-height: 1.4;
				color: var(--vscode-descriptionForeground);
			}

			.hint code-icon {
				flex: none;
				margin-block-start: 0.1rem;
			}

			gl-checkbox {
				font-size: 1.3rem;
			}

			input[type='number'] {
				width: 8rem;
				padding: 0.5rem 0.7rem;
				font-family: var(--vscode-font-family);
				font-size: 1.25rem;
				color: var(--vscode-input-foreground);
				background-color: var(--vscode-input-background);
				border: var(--gl-border-width) solid var(--vscode-input-border, transparent);
				border-radius: var(--gl-input-border-radius, 0.4rem);
			}

			input[type='number']:focus {
				${focusOutline}
			}

			.checkgroup {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-8);
			}

			.checkgroup__option {
				flex: 1 1 0;
				min-width: 13rem;
				padding: 0.9rem 1.1rem;
				border: var(--gl-border-width) solid var(--gl-color-border-raised);
				border-radius: var(--gl-radius-md);
			}

			.checkgroup__option--on {
				background-color: color-mix(in srgb, var(--vscode-button-background) 16%, transparent);
				border-color: color-mix(in srgb, var(--vscode-button-background) 70%, transparent);
			}

			.checkgroup__option .hint {
				margin-block-start: 0.5rem;
			}

			.info {
				display: flex;
				gap: var(--gl-space-8);
				padding: var(--gl-space-10) var(--gl-space-12);
				font-size: 1.2rem;
				line-height: 1.5;
				color: var(--gl-color-feedback-info-fg);
				background-color: var(--gl-color-feedback-info-bg);
				border: var(--gl-border-width) solid var(--gl-color-feedback-info-border);
				border-radius: var(--gl-radius-md);
			}

			.info > span {
				flex: 1;
			}

			.info gl-button {
				flex: none;
				margin-block: calc(var(--gl-space-4) * -1);
				margin-inline-end: calc(var(--gl-space-4) * -1);
			}
		`,
	];

	@consume({ context: settingsStateContext })
	private _state!: SettingsState;

	@consume({ context: onboardingDismissalsContext, subscribe: true })
	private _dismissals?: OnboardingDismissals;

	@property({ attribute: false })
	descriptor!: SettingDescriptor;

	@property({ attribute: false })
	actions?: SettingsActions;

	@property({ type: Boolean, reflect: true })
	highlighted: boolean = false;

	@property({ type: Boolean, reflect: true })
	indent: boolean = false;

	/** Local draft for the number input while the user is editing; undefined renders the config value. */
	@state()
	private _numberDraft: string | undefined;

	/** Tracks the descriptor key across renders so the draft can be reset when this reused instance switches descriptors. */
	private _lastDescriptorKey: string | undefined;

	private get visible(): boolean {
		// A search/anchor match force-reveals a `visibleWhen`-hidden control so
		// arriving at the category always surfaces the matched setting
		if (this.highlighted) return true;

		const visibleWhen = this.descriptor.visibleWhen;
		return visibleWhen == null || evaluateStateExpression(visibleWhen, path => this._state.getSettingValue(path));
	}

	private get enabled(): boolean {
		const d = this.descriptor;
		if (d.kind === 'info' || !('enabledWhen' in d) || d.enabledWhen == null) return true;

		return evaluateStateExpression(d.enabledWhen, path => this._state.getSettingValue(path));
	}

	override willUpdate(): void {
		const d = this.descriptor;

		// A single instance is reused for different descriptors (position-based reuse when switching
		// categories), so drop the in-progress number draft when the descriptor identity changes
		const descriptorKey = 'key' in d ? d.key : d.kind;
		if (descriptorKey !== this._lastDescriptorKey) {
			this._lastDescriptorKey = descriptorKey;
			this._numberDraft = undefined;
		}

		// Reflect to the native attribute so the host collapses (`[hidden]` display: none)
		this.toggleAttribute('hidden', !this.visible);
		this.indent = d.kind !== 'info' && d.indent === true;
	}

	override render(): unknown {
		if (!this.visible) return nothing;

		const d = this.descriptor;
		const enabled = this.enabled;

		return html`<div class="control ${enabled ? '' : 'control--disabled'}">${this.renderControl(d, enabled)}</div>`;
	}

	private renderControl(d: SettingDescriptor, enabled: boolean) {
		switch (d.kind) {
			case 'check':
				return this.renderCheck(d, enabled);

			case 'select':
				return html`${this.renderRowLabel(
					d.label,
					html`<gl-select
						label=${d.label}
						.options=${d.options}
						.value=${String(this._state.getSettingValue(d.key) ?? '')}
						?disabled=${!enabled}
						@gl-change-value=${(e: Event) =>
							this.actions?.applyOption(d.key, (e.target as HTMLElement & { value: string }).value)}
					></gl-select>`,
				)}${this.renderHint(d.hint)}`;

			case 'segmented':
				return html`${this.renderRowLabel(
					d.label,
					html`<gl-segmented-control
						label=${d.label}
						.options=${d.options}
						.value=${String(this._state.getSettingValue(d.key) ?? '')}
						?disabled=${!enabled}
						@gl-change-value=${(e: Event) =>
							this.actions?.applyOption(
								d.key,
								(e.target as HTMLElement & { value?: string }).value ?? '',
							)}
					></gl-segmented-control>`,
				)}${this.renderHint(d.hint)}`;

			case 'text':
				return html`<gl-format-input
						.descriptor=${d}
						.actions=${this.actions}
						?disabled=${!enabled}
					></gl-format-input>
					${this.renderHint(d.hint)}`;

			case 'number':
				return html`${this.renderRowLabel(
					d.label,
					html`<input
						type="number"
						.value=${this._numberDraft ?? String(this._state.getSettingValue(d.key) ?? '')}
						placeholder=${ifDefined(d.placeholder)}
						?disabled=${!enabled}
						aria-label=${d.label}
						@input=${(e: Event) => {
							// Buffer typing locally so a mid-edit config push doesn't reset `.value`
							this._numberDraft = (e.target as HTMLInputElement).value;
						}}
						@blur=${() => this.commitNumber(d)}
						@keydown=${(e: KeyboardEvent) => {
							// Enter commits in place (focus stays put), matching the format inputs
							if (e.key === 'Enter') {
								this.commitNumber(d);
							} else if (e.key === 'Escape' && this._numberDraft !== undefined) {
								// Revert to the committed config value
								this._numberDraft = undefined;
							}
						}}
					/>`,
				)}${this.renderHint(d.hint)}`;

			case 'slider':
				return html`${this.renderRowLabel(
					d.label,
					html`<gl-slider
						label=${d.label}
						.value=${Number(this._state.getSettingValue(d.key) ?? d.min)}
						min=${d.min}
						max=${d.max}
						step=${d.step}
						unit=${d.unit ?? ''}
						?disabled=${!enabled}
						@gl-change-value=${(e: Event) =>
							this.actions?.applyValue(d.key, (e.target as HTMLElement & { value: number }).value)}
					></gl-slider>`,
				)}${this.renderHint(d.hint)}`;

			case 'checkgroup': {
				const current = this._state.getSettingValue<string[]>(d.key) ?? [];
				return html`<span class="label" id="checkgroup-label-${d.key}">${d.label}</span>
					<div class="checkgroup" role="group" aria-labelledby="checkgroup-label-${d.key}">
						${d.options.map(o => {
							const on = current.includes(o.value);
							return html`<div class="checkgroup__option ${on ? 'checkgroup__option--on' : ''}">
								<gl-checkbox
									.checked=${on}
									?disabled=${!enabled}
									@gl-change-value=${(e: Event) =>
										this.actions?.applyArrayMember(
											d.key,
											o.value,
											(e.target as HTMLElement & { checked: boolean }).checked,
										)}
									>${o.label}</gl-checkbox
								>
								${o.hint ? html`<p class="hint">${o.hint}</p>` : nothing}
							</div>`;
						})}
					</div>
					${this.renderHint(d.hint)}`;
			}

			case 'autolinks':
				return html`<gl-settings-autolinks .actions=${this.actions}></gl-settings-autolinks>`;

			case 'remotes':
				return html`<gl-settings-remotes .actions=${this.actions}></gl-settings-remotes>`;

			case 'hiddenRefs':
				return html`<gl-settings-hidden-refs .actions=${this.actions}></gl-settings-hidden-refs>`;

			case 'scm-views':
				return html`<gl-settings-scm-views .actions=${this.actions}></gl-settings-scm-views>`;

			case 'integrations':
				return html`<gl-settings-integrations .actions=${this.actions}></gl-settings-integrations>`;

			case 'ai':
				return html`<gl-settings-ai .actions=${this.actions}></gl-settings-ai>`;

			case 'agents':
				return html`<gl-settings-agents .actions=${this.actions}></gl-settings-agents>`;

			case 'setup':
				return html`<gl-settings-setup .actions=${this.actions}></gl-settings-setup>`;

			case 'account':
				return html`<gl-settings-account .actions=${this.actions}></gl-settings-account>`;

			case 'notifications':
				return html`<gl-settings-notifications .actions=${this.actions}></gl-settings-notifications>`;

			case 'info': {
				const { dismissKey } = d;
				if (dismissKey != null && this._dismissals?.get(dismissKey) !== false) return nothing;

				return html`<div class="info" role="note">
					<code-icon icon="info" aria-hidden="true"></code-icon>
					<span>${linkify(d.text)}</span>
					${
						dismissKey != null
							? html`<gl-button
									appearance="toolbar"
									aria-label=${l10n.t('Dismiss')}
									@click=${() => this.dismissInfo(dismissKey)}
								>
									<code-icon icon="close"></code-icon>
								</gl-button>`
							: nothing
					}
				</div>`;
			}
		}
	}

	private dismissInfo(key: OnboardingKeys): void {
		const root = this.getRootNode();
		const heading = root instanceof ShadowRoot ? root.querySelector<HTMLElement>('#category-title') : null;
		this._dismissals?.dismiss(key);
		heading?.focus();
	}

	private renderCheck(d: CheckDescriptor, enabled: boolean) {
		let checked: boolean;
		let indeterminate = false;

		switch (d.type) {
			case 'custom':
				checked = this._state.customSettings.get()[d.key] ?? false;
				break;
			case 'array':
				checked = (this._state.getSettingValue<string[]>(d.key) ?? []).includes(d.value ?? '');
				break;
			case 'object':
				checked = Boolean(this._state.getSettingValue<unknown>(`${d.key}.${d.path ?? ''}`));
				break;
			default: {
				const value = this._state.getSettingValue<unknown>(d.key);
				if (d.valueOff !== undefined) {
					// Tri-state (legacy data-value-off): checked when the value differs from
					// the off value; indeterminate renders a literal null
					checked = String(d.valueOff) !== String(value);
					indeterminate = value === null;
				} else {
					checked = Boolean(value);
				}
				break;
			}
		}

		return html`<gl-checkbox
				.checked=${checked}
				.indeterminate=${indeterminate}
				?disabled=${!enabled}
				@gl-change-value=${(e: Event) => {
					void this.actions?.applyCheck(d, (e.target as HTMLElement & { checked: boolean }).checked);
				}}
				>${d.label}</gl-checkbox
			>${this.renderHint(d.hint)}`;
	}

	/**
	 * Commits the number draft on blur/Enter, mirroring `gl-format-input`: an untouched field
	 * carries no draft, so a bare focus/blur never writes (previously an empty box committed
	 * the default — or `null` — over a value the field couldn't display, e.g. `'auto'`).
	 */
	private commitNumber(d: NumberDescriptor): void {
		if (this._numberDraft === undefined) return;

		const value = this._numberDraft;
		this._numberDraft = undefined;
		void this.actions?.applyNumber(d.key, value, d.defaultValue);
	}

	private renderRowLabel(label: string, control: unknown) {
		return html`<div class="row"><span class="row__label">${label}</span>${control}</div>`;
	}

	private renderHint(hint: string | undefined) {
		if (!hint) return nothing;
		return html`<p class="hint">
			<code-icon icon="info" aria-hidden="true"></code-icon><span>${linkify(hint)}</span>
		</p>`;
	}
}
