import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { focusOutline, srOnly } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { HiddenRefPatternEdit, HiddenRefRefusalReason } from '@gitlens/git/utils/hiddenRefs.utils.js';
import type { SettingsActions } from '../actions.js';
import type { SettingsState } from '../state.js';
import { settingsStateContext } from '../state.js';
import type { HiddenRefRow } from './settings-hidden-refs.utils.js';
import { getHiddenRefRows, validateHiddenRefInput } from './settings-hidden-refs.utils.js';
import '../../shared/components/button.js';
import '../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/tooltip.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-settings-hidden-refs']: GlSettingsHiddenRefs;
	}
}

const builtInLabels: Readonly<Record<string, { name: string; description: string }>> = {
	'refs/agents/*': {
		name: l10n.t('Agent checkpoints'),
		description: l10n.t('VS Code Agent Host, one per agent turn'),
	},
	'refs/prefetch/*': {
		name: l10n.t('Prefetched commits'),
		description: l10n.t('Git maintenance, not yet fetched'),
	},
};

function getRefusalMessage(reason: HiddenRefRefusalReason): string {
	switch (reason) {
		case 'coreNamespace':
			return l10n.t("Branches, remotes, tags and stashes can't be hidden. Name another ref namespace.");
		case 'negation':
			return l10n.t("Patterns can't start with ! to show refs again. Turn a pattern off instead.");
		case 'invalid':
			return l10n.t('This pattern needs a value of true or false.');
	}
}

@customElement('gl-settings-hidden-refs')
export class GlSettingsHiddenRefs extends SignalWatcher(LitElement) {
	static override styles = [
		boxSizingBase,
		srOnly,
		css`
			:host {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-12);
			}

			.toolbar {
				display: flex;
				justify-content: flex-end;
			}

			.list-box {
				border: var(--gl-border-width) solid var(--gl-color-divider-base);
				border-radius: var(--gl-radius-sm);
			}

			.header,
			.row {
				display: grid;
				grid-template-columns: minmax(0, 1fr) 9rem 2.8rem;
				gap: var(--gl-space-10);
				align-items: center;
				padding-inline: var(--gl-space-12);
			}

			.header {
				padding-block: var(--gl-space-6);
				font-size: 1.1rem;
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.04em;
				border-block-end: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.list {
				margin: 0;
				padding: 0;
				list-style: none;
			}

			.row {
				padding-block: var(--gl-space-8);
			}

			.row + .row {
				border-block-start: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.row__main {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-2);
				min-width: 0;
			}

			gl-checkbox {
				margin-block: 0;
			}

			.row__detail {
				margin-inline-start: 2.4rem;
				font-size: 1.2rem;
				line-height: 1.4;
				color: var(--vscode-descriptionForeground);
				overflow-wrap: anywhere;
			}

			.row__detail--error {
				color: var(--gl-color-feedback-danger-quiet-fg);
			}

			code {
				font-family: var(--vscode-editor-font-family);
				font-size: 1.15rem;
			}

			.badge {
				justify-self: start;
				padding: 0.1rem var(--gl-space-6);
				font-size: 1.05rem;
				color: var(--vscode-descriptionForeground);
				white-space: nowrap;
				border: var(--gl-border-width) solid var(--gl-color-divider-base);
				border-radius: var(--gl-radius-circle);
			}

			.badge--built-in {
				background-color: var(--vscode-badge-background);
				color: var(--vscode-badge-foreground);
				border-color: transparent;
			}

			.badge:focus-visible {
				${focusOutline}
			}

			.remove {
				justify-self: center;
				padding: var(--gl-space-4);
				color: var(--vscode-descriptionForeground);
				cursor: pointer;
				background: transparent;
				border: none;
				border-radius: var(--gl-radius-sm);
			}

			.remove:hover {
				color: var(--gl-color-action-quiet-fg);
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
				background-color: var(--gl-color-action-quiet-bg-hover);
			}

			.remove:focus-visible {
				${focusOutline}
			}

			.empty {
				margin: 0;
				font-size: 1.2rem;
				color: var(--vscode-descriptionForeground);
			}

			.add {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-6);
			}

			.add label {
				font-size: 1.2rem;
				color: var(--vscode-descriptionForeground);
			}

			.add__field {
				display: flex;
				gap: var(--gl-space-8);
			}

			.add__field input {
				flex: 1 1 auto;
				min-width: 0;
				padding: var(--gl-space-6) var(--gl-space-8);
				font-family: var(--vscode-editor-font-family);
				font-size: 1.2rem;
				color: var(--vscode-input-foreground);
				background-color: var(--vscode-input-background);
				border: var(--gl-border-width) solid var(--vscode-input-border, transparent);
				border-radius: var(--gl-input-border-radius, 0.4rem);
			}

			.add__field input:focus {
				${focusOutline}
			}

			.add__field input[aria-invalid='true'] {
				border-color: var(--vscode-inputValidation-errorBorder);
			}

			.hint {
				margin: 0;
				font-size: 1.2rem;
				line-height: 1.5;
				color: var(--vscode-descriptionForeground);
			}

			.error {
				margin: 0;
				font-size: 1.2rem;
				line-height: 1.5;
				color: var(--gl-color-feedback-danger-quiet-fg);
			}

			.error:empty {
				display: none;
			}
		`,
	];

	@consume({ context: settingsStateContext })
	private _state!: SettingsState;

	@property({ attribute: false })
	actions?: SettingsActions;

	@query('#hidden-refs-add')
	private _input?: HTMLInputElement;

	@state()
	private _inputValue = '';

	@state()
	private _pending = new Map<string, boolean>();

	@state()
	private _saving = false;

	@state()
	private _failed = false;

	override willUpdate(): void {
		if (!this._pending.size) return;

		const rows = getHiddenRefRows(this._state.hiddenRefPatterns.get());
		const settled = [...this._pending].filter(([pattern, enabled]) =>
			rows.some(r => r.pattern === pattern && r.enabled === enabled),
		);
		if (!settled.length) return;

		const pending = new Map(this._pending);
		for (const [pattern] of settled) {
			pending.delete(pattern);
		}
		this._pending = pending;
	}

	private async write(edits: HiddenRefPatternEdit[]): Promise<boolean> {
		this._failed = false;
		const saved = (await this.actions?.updateHiddenRefPatterns(edits)) ?? false;
		this._failed = !saved;
		return saved;
	}

	private async toggle(row: HiddenRefRow, enabled: boolean): Promise<void> {
		this._pending = new Map(this._pending).set(row.pattern, enabled);
		if (await this.write([{ pattern: row.pattern, value: enabled }])) return;

		const pending = new Map(this._pending);
		pending.delete(row.pattern);
		this._pending = pending;
	}

	private async removePattern(row: HiddenRefRow): Promise<void> {
		await this.write([{ pattern: row.pattern, value: undefined }]);
		void this.updateComplete.then(() => this._input?.focus());
	}

	private resetToDefaults(rows: readonly HiddenRefRow[]): void {
		void this.write(rows.filter(r => r.builtIn).map(r => ({ pattern: r.pattern, value: undefined })));
	}

	private async add(): Promise<void> {
		const validation = validateHiddenRefInput(this._inputValue, this._state.hiddenRefPatterns.get());
		if (validation.status !== 'valid' || this._saving) return;

		this._saving = true;
		const saved = await this.write([{ pattern: validation.key, value: true }]);
		this._saving = false;
		if (saved) {
			this._inputValue = '';
		}
	}

	private renderSource(row: HiddenRefRow) {
		if (row.builtIn) return html`<span class="badge badge--built-in">${l10n.t('Built in')}</span>`;

		switch (row.source?.scope) {
			case 'workspace':
				if (row.source.overridesGlobal) {
					const tooltip = l10n.t('The workspace setting overrides your user setting');
					return html`<gl-tooltip content=${tooltip}
						><span class="badge" tabindex="0"
							>${l10n.t('Workspace')}<span class="sr-only">${tooltip}</span></span
						></gl-tooltip
					>`;
				}
				return html`<span class="badge">${l10n.t('Workspace')}</span>`;
			case 'global':
				return html`<span class="badge">${l10n.t('User')}</span>`;
			default:
				return html`<span></span>`;
		}
	}

	private renderDetail(row: HiddenRefRow) {
		if (row.invalid) {
			return html`<span class="row__detail row__detail--error"
				>${localizedContent(l10n.t('Invalid value: {pattern} must be true or false'), {
					pattern: html`<code dir="ltr">${row.pattern}</code>`,
				})}</span
			>`;
		}

		if (row.refused != null) {
			return html`<span class="row__detail row__detail--error">${getRefusalMessage(row.refused)}</span>`;
		}

		if (row.builtIn) {
			const labels = builtInLabels[row.pattern];
			return html`<span class="row__detail"
				><code dir="ltr">${row.pattern}</code>${labels != null ? html` · ${labels.description}` : nothing}</span
			>`;
		}

		if (row.covers != null) {
			return html`<span class="row__detail">${l10n.t('Also covers {0}', `${row.covers}/…`)}</span>`;
		}

		return nothing;
	}

	private renderRow(row: HiddenRefRow) {
		const checked = this._pending.get(row.pattern) ?? row.enabled;
		const label = row.builtIn ? (builtInLabels[row.pattern]?.name ?? row.pattern) : undefined;

		return html`<li class="row" role="listitem">
			<span class="row__main">
				<gl-checkbox
					.checked=${checked}
					@gl-change-value=${(e: Event) =>
						void this.toggle(row, (e.target as HTMLElement & { checked: boolean }).checked)}
					>${label ?? html`<code dir="ltr">${row.pattern}</code>`}</gl-checkbox
				>
				${this.renderDetail(row)}
			</span>
			${this.renderSource(row)}
			${
				row.builtIn
					? html`<span></span>`
					: html`<button
							type="button"
							class="remove"
							aria-label=${l10n.t('Remove {0}', row.pattern)}
							title=${l10n.t('Remove {0}', row.pattern)}
							@click=${() => void this.removePattern(row)}
						>
							<code-icon icon="trash" aria-hidden="true"></code-icon>
						</button>`
			}
		</li>`;
	}

	private renderAdd() {
		const validation = validateHiddenRefInput(this._inputValue, this._state.hiddenRefPatterns.get());
		let message: string | undefined;
		if (validation.status === 'refused') {
			message = getRefusalMessage(validation.reason);
		} else if (validation.status === 'duplicate') {
			message = l10n.t('Already in the list as {0}', validation.existing);
		}

		return html`<div class="add">
			<label for="hidden-refs-add">${l10n.t('Add a pattern')}</label>
			<div class="add__field">
				<input
					id="hidden-refs-add"
					type="text"
					placeholder="refs/my-tool/*"
					spellcheck="false"
					autocomplete="off"
					aria-invalid=${message != null ? 'true' : 'false'}
					aria-describedby="hidden-refs-add-status hidden-refs-add-saves hidden-refs-add-hint"
					.value=${this._inputValue}
					@input=${(e: InputEvent) => {
						this._inputValue = (e.target as HTMLInputElement).value;
					}}
					@keydown=${(e: KeyboardEvent) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							void this.add();
						}
					}}
				/>
				<gl-button ?disabled=${validation.status !== 'valid' || this._saving} @click=${() => void this.add()}
					>${l10n.t('Hide')}</gl-button
				>
			</div>
			<p id="hidden-refs-add-status" class="error" aria-live="polite">${message ?? nothing}</p>
			${
				validation.status === 'valid'
					? html`<p id="hidden-refs-add-saves" class="hint">
							${localizedContent(l10n.t('Saves as {key}'), {
								key: html`<code dir="ltr">${validation.key}</code>`,
							})}
						</p>`
					: nothing
			}
			<p id="hidden-refs-add-hint" class="hint">
				${localizedContent(
					l10n.t(
						"Full ref names; {glob} matches nested refs. Branches, remotes, tags and stashes can't be hidden.",
					),
					{ glob: html`<code dir="ltr">*</code>` },
				)}
			</p>
		</div>`;
	}

	override render(): unknown {
		const rows = getHiddenRefRows(this._state.hiddenRefPatterns.get());
		const hasCustom = rows.some(r => !r.builtIn);
		const canReset = rows.some(r => r.builtIn && r.source != null);

		return html`${
				canReset
					? html`<div class="toolbar">
							<gl-button appearance="link" @click=${() => this.resetToDefaults(rows)}
								>${l10n.t('Reset to defaults')}</gl-button
							>
						</div>`
					: nothing
			}
			<div class="list-box">
				<div class="header" aria-hidden="true">
					<span>${l10n.t('Pattern')}</span><span>${l10n.t('Source')}</span><span></span>
				</div>
				<ul class="list" role="list" aria-label=${l10n.t('Hidden ref patterns')}>
					${rows.map(r => this.renderRow(r))}
				</ul>
			</div>
			<p class="error" role="alert">${this._failed ? l10n.t("Couldn't save the change. Try again.") : nothing}</p>
			${hasCustom ? nothing : html`<p class="empty">${l10n.t('No custom patterns yet.')}</p>`} ${this.renderAdd()}`;
	}
}
