import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { focusOutline } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase, linkBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import { areEqual } from '@gitlens/utils/object.js';
import type { CustomRemoteType, RemotesUrlsConfig } from '../../../../config.js';
import type { SettingsRemotesRequest } from '../../../settings/protocol.js';
import type { RemoteRuleDraft, SettingsActions } from '../actions.js';
import type { SettingsState } from '../state.js';
import { settingsStateContext } from '../state.js';
import type { AppendState, MatcherMode, RecordedWrite, RemoteDraft } from './settings-remotes.utils.js';
import {
	blankDraft,
	consumeWrite,
	createRequestedDraft,
	findEntryIndex,
	findRequestedEntryIndex,
	hasUnsavedEdits,
	idleAppend,
	isEntryLive,
	isPersistable,
	projectEntry,
	rememberWrite,
	requestAppend,
	settleAppend,
	urlsComplete,
} from './settings-remotes.utils.js';
import '../../shared/components/button.js';
import '../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';
import '../../shared/components/segmented/segmented.js';
import '../../shared/components/select/select.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-settings-remotes']: GlSettingsRemotes;
	}
}

/** Provider type options, ordered by how commonly they're self-hosted (most common first). */
const typeOptions: { value: CustomRemoteType; label: string }[] = [
	{ value: 'GitHub', label: 'GitHub' },
	{ value: 'GitLab', label: 'GitLab' },
	{ value: 'Bitbucket', label: 'Bitbucket' },
	{ value: 'BitbucketServer', label: 'Bitbucket Server' },
	{ value: 'AzureDevOps', label: 'Azure DevOps' },
	{ value: 'Gitea', label: 'Gitea' },
	{ value: 'Gerrit', label: 'Gerrit' },
	{ value: 'GoogleSource', label: 'Google Source' },
	{ value: 'Custom', label: l10n.t('Custom') },
];

const typeLabels = new Map(typeOptions.map(o => [o.value, o.label]));

/** Options for the domain/regex matcher-mode segmented control. */
const matcherModeOptions: { value: MatcherMode; label: string }[] = [
	{ value: 'domain', label: l10n.t('Domain') },
	{ value: 'regex', label: l10n.t('Regex') },
];

/**
 * Provider types whose self-hosted URLs are path-structural (the built-in matchers
 * use URL regexes, `matcher.ts:57-58`), so an exact-domain matcher — which only
 * compares the host by equality (`matcher.ts:161`) — usually won't resolve their
 * links. The editor steers these toward the regex matcher.
 */
const serverStyleTypes = new Set<CustomRemoteType>(['BitbucketServer', 'Gerrit', 'AzureDevOps']);

/**
 * The `urls` template fields, in editor order, each with the interpolation tokens
 * its consumer (`custom.ts`) actually supplies for that URL — NOT the CommitFormatter
 * tokens. `${repo}` is available to every template.
 */
/* eslint-disable no-template-curly-in-string -- the token strings are literal `${...}` template syntax shown to the user, not JS interpolation */
const urlFields: { key: keyof RemotesUrlsConfig; label: string; required: boolean; tokens: string[] }[] = [
	{ key: 'repository', label: l10n.t('Repository'), required: true, tokens: ['${repo}'] },
	{ key: 'branches', label: l10n.t('Branches'), required: true, tokens: ['${repo}'] },
	{ key: 'branch', label: l10n.t('Branch'), required: true, tokens: ['${repo}', '${branch}'] },
	{ key: 'commit', label: l10n.t('Commit'), required: true, tokens: ['${repo}', '${id}'] },
	{ key: 'file', label: l10n.t('File'), required: true, tokens: ['${repo}', '${file}', '${line}'] },
	{
		key: 'fileInBranch',
		label: l10n.t('File (in branch)'),
		required: true,
		tokens: ['${repo}', '${branch}', '${file}', '${line}'],
	},
	{
		key: 'fileInCommit',
		label: l10n.t('File (in commit)'),
		required: true,
		tokens: ['${repo}', '${id}', '${file}', '${line}'],
	},
	{ key: 'fileLine', label: l10n.t('File line'), required: true, tokens: ['${line}'] },
	{ key: 'fileRange', label: l10n.t('File range'), required: true, tokens: ['${start}', '${end}'] },
	{
		key: 'comparison',
		label: l10n.t('Comparison (optional)'),
		required: false,
		tokens: ['${repo}', '${ref1}', '${ref2}', '${notation}'],
	},
	{
		key: 'createPullRequest',
		label: l10n.t('Create pull request (optional)'),
		required: false,
		tokens: ['${repo}', '${base}', '${head}'],
	},
	{
		key: 'avatar',
		label: l10n.t('Avatar (optional)'),
		required: false,
		tokens: ['${email}', '${emailName}', '${domain}', '${size}'],
	},
];
/* eslint-enable no-template-curly-in-string */

/**
 * The custom-remotes editor — add/edit/remove `gitlens.remotes` entries.
 *
 * Collapsed rows summarize each entry (type + matcher); one row expands at a time
 * (accordion) into a full editor: the matcher toggle (domain⇄regex), name/protocol/
 * ignore-SSL, and — only for `type: Custom` — the `urls` template block.
 *
 * Persistence mirrors the autolinks editor: every commit rewrites the whole array
 * via {@link SettingsActions.applyRemoteRule} (whole-entry, never a single property,
 * so a matcher-mode switch can't leave a stale `domain`/`regex` behind). An entry is
 * only persisted once it would survive the permissive consumer — it has a matcher,
 * and (for `type: Custom`) a complete `urls` block. A non-compiling regex is written
 * anyway and warned about (the consumer safely skips + logs it), matching autolinks'
 * write-and-warn model.
 */
@customElement('gl-settings-remotes')
export class GlSettingsRemotes extends SignalWatcher(LitElement) {
	static override styles = [
		boxSizingBase,
		linkBase,
		css`
			:host {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-12);
			}

			.rules {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-8);
			}

			.rule {
				border: var(--gl-border-width) solid var(--gl-color-border-raised);
				border-radius: var(--gl-radius-md);
			}

			.rule__summary {
				display: flex;
				gap: var(--gl-space-8);
				align-items: center;
				padding: var(--gl-space-6) var(--gl-space-8);
			}

			.rule__expander {
				display: inline-flex;
				flex: none;
				align-items: center;
				justify-content: center;
				padding: var(--gl-space-4);
				color: var(--vscode-descriptionForeground);
				cursor: pointer;
				background: transparent;
				border: none;
				border-radius: var(--gl-radius-sm);
			}

			.rule__expander:hover {
				color: var(--gl-color-action-quiet-fg);
				outline: var(--gl-border-width) dashed var(--gl-color-action-quiet-outline-hover);
				outline-offset: -1px;
				background-color: var(--gl-color-action-quiet-bg-hover);
			}

			.rule__expander:focus-visible {
				${focusOutline}
			}

			.rule__title {
				flex: 1;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				font-size: 1.25rem;
				color: var(--color-foreground);
				white-space: nowrap;
			}

			.rule__title-type {
				font-weight: var(--gl-font-weight-semibold);
			}

			.rule__title-type:dir(rtl),
			:host(:dir(rtl)) .rule__title-type {
				display: inline-block;
				max-width: 100%;
				overflow: hidden;
				text-overflow: ellipsis;
				vertical-align: text-bottom;
			}

			.rule__title-matcher {
				color: var(--vscode-descriptionForeground);
			}

			.rule__title-matcher code {
				font-family: var(--vscode-editor-font-family);
				font-size: 1.1rem;
			}

			.rule__title-unset {
				font-style: italic;
				color: var(--vscode-descriptionForeground);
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

			.rule__editor {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-12);
				padding: var(--gl-space-12);
				border-block-start: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.field {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-4);
			}

			.field__label {
				font-size: 1.2rem;
				color: var(--color-foreground);
			}

			.field__row {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-8);
				align-items: center;
			}

			input[type='text'] {
				flex: 1;
				min-width: 20rem;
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

			input.invalid {
				border-color: var(--vscode-inputValidation-errorBorder);
			}

			.subfields {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-12);
			}

			.subfields .field {
				flex: 1;
				min-width: 16rem;
			}

			.urls {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-10);
				padding-block-start: var(--gl-space-8);
				border-block-start: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.urls__heading {
				font-size: 1.2rem;
				font-weight: var(--gl-font-weight-semibold);
				color: var(--color-foreground);
			}

			.field__tokens {
				font-size: 1.1rem;
				color: var(--vscode-descriptionForeground);
			}

			.field__tokens code {
				font-family: var(--vscode-editor-font-family);
				font-size: 1.05rem;
			}

			.notice {
				display: flex;
				gap: var(--gl-space-6);
				align-items: flex-start;
				font-size: 1.15rem;
				line-height: 1.5;
			}

			.notice code-icon {
				flex: none;
				margin-block-start: 0.1rem;
			}

			.notice--warning {
				color: var(--gl-color-feedback-danger-quiet-fg);
			}

			.notice--hint {
				color: var(--vscode-descriptionForeground);
			}

			.hint {
				font-size: 1.15rem;
				line-height: 1.5;
				color: var(--vscode-descriptionForeground);
			}

			gl-button {
				align-self: flex-start;
			}
		`,
	];

	@consume({ context: settingsStateContext })
	private _state!: SettingsState;

	@property({ attribute: false })
	actions?: SettingsActions;

	@query('gl-button')
	private _addButton?: HTMLElement;

	/**
	 * The row currently open for editing (accordion — at most one). A brand-new row
	 * lives here until its first persist; an existing row is loaded here on expand so
	 * the matcher-mode toggle and in-progress (not-yet-valid) edits have somewhere to
	 * live without clobbering the persisted config.
	 */
	@state()
	private _draft?: RemoteDraft;

	/** Config index the draft maps to; equals `remotes.length` for a not-yet-persisted new row. */
	@state()
	private _draftIndex?: number;

	/** True until the draft's first persist (so deleting it needs no config write). */
	private _draftIsNew = false;

	/**
	 * The projected persisted entry the open draft currently maps to (unset for a new
	 * row). Config is the source of truth for what's live; this is how we tell whether
	 * a `remotes` change was our own write settling or an external `settings.json` edit
	 * that shifted/removed the entry we're editing — see {@link willUpdate}.
	 */
	private _draftBaseline?: RemoteRuleDraft;
	private _draftOrigin?: RemoteDraft;

	private _append: AppendState = idleAppend;

	private _recentWrites: RecordedWrite[] = [];

	/** Transient notice shown when an external edit forced an open draft to be discarded. */
	@state()
	private _externalNotice?: string;

	private _appliedRequest?: SettingsRemotesRequest;

	private get remotes(): RemoteRuleDraft[] {
		return this._state.getSettingValue<RemoteRuleDraft[]>('remotes') ?? [];
	}

	override willUpdate(): void {
		// KEEP: read both signals before any early return, or their changes won't re-run this
		const remotes = this.remotes;
		const request = this._state.remotesRequest.get();
		if (request != null && request !== this._appliedRequest) {
			this._appliedRequest = request;
			this.applyRequest(request, remotes);
		}

		// Only a persisted, open row reconciles against config — a brand-new draft owns
		// its appended slot and has no baseline yet.
		if (this._draft == null || this._draftIsNew || this._draftIndex == null) return;

		const current = remotes[this._draftIndex];
		// Still what we last synced to — nothing external changed.
		if (current != null && areEqual(current, this._draftBaseline)) return;

		// Our own optimistic write (or its echo) landing in this slot — adopt it as the
		// new baseline rather than mistaking an in-flight commit for an external change.
		if (current != null && areEqual(current, projectEntry(this._draft))) {
			this._draftBaseline = projectEntry(this._draft);
			return;
		}

		// KEEP: echoes arrive in order; an unacknowledged write of this draft isn't an outside edit
		const remaining = consumeWrite(this._recentWrites, current, Date.now());
		if (remaining != null) {
			this._recentWrites = remaining;
			return;
		}

		// The slot changed to something we didn't cause. If our entry merely shifted
		// position, follow it; otherwise it was removed or changed out from under us —
		// discard the now-stale in-progress edit and say why.
		const relocated = findEntryIndex(remotes, this._draftBaseline);
		if (relocated !== -1) {
			this._draftIndex = relocated;
			return;
		}

		this._draft = undefined;
		this._draftIndex = undefined;
		this._draftIsNew = false;
		this._draftBaseline = undefined;
		this._recentWrites = [];
		this._externalNotice = l10n.t(
			'This remote was changed outside the editor, so your unsaved edits were discarded.',
		);
	}

	private addDraftRule = (): void => {
		this._externalNotice = undefined;
		// Never discard an unconfirmed new draft — just refocus it
		if (!(this._draftIsNew && this._draft != null)) {
			this._draft = { ...blankDraft };
			this._draftOrigin = this._draft;
			this._draftIndex = this.remotes.length;
			this._draftIsNew = true;
			this._draftBaseline = undefined;
			this._recentWrites = [];
		}
		this.focusOpenRule();
	};

	private applyRequest(request: SettingsRemotesRequest, remotes: readonly RemoteRuleDraft[]): void {
		const index = request.kind === 'reveal' ? findRequestedEntryIndex(remotes, request) : -1;
		if (request.kind === 'reveal' && index === -1) return;

		const alreadyOpen = request.kind === 'reveal' && this._draftIndex === index && this._draft != null;
		const unsaved = hasUnsavedEdits(this._draft, this._draftIsNew, this._draftBaseline, this._draftOrigin);
		if (!alreadyOpen && unsaved) {
			this._externalNotice = l10n.t(
				'Finish or discard the rule you are editing first. The requested rule was not opened.',
			);
			this.focusOpenRule();
			return;
		}

		// KEEP: only an accepted request moves "Save for"; a refused one must not redirect the retained draft's saves
		if (!unsaved && request.scope != null && this._state.scopes.get().some(([scope]) => scope === request.scope)) {
			this._state.scope.set(request.scope);
		}

		if (request.kind === 'draft') {
			this._externalNotice = undefined;
			this._draft = createRequestedDraft(request);
			this._draftOrigin = this._draft;
			this._draftIndex = remotes.length;
			this._draftIsNew = true;
			this._draftBaseline = undefined;
			this._recentWrites = [];
		} else if (!alreadyOpen) {
			this.toggleExpand(index);
		}

		this.focusOpenRule();
	}

	private focusOpenRule(): void {
		void this.updateComplete.then(() => {
			this.renderRoot
				.querySelector<HTMLElement>(`.rule[data-index="${this._draftIndex}"] .rule__type gl-select`)
				?.focus();
		});
	}

	private toggleExpand(index: number): void {
		this._externalNotice = undefined;
		if (this._draftIndex === index && this._draft != null) {
			// Collapse — a persisted row keeps its config value; an unsaved new row is discarded
			this._draft = undefined;
			this._draftIndex = undefined;
			this._draftIsNew = false;
			this._draftBaseline = undefined;
			this._recentWrites = [];
			return;
		}

		const entry = this.remotes[index];
		if (entry == null) return;

		this._draft = {
			...entry,
			// A persisted entry has exactly one matcher; regex wins if somehow both are present
			matcherMode: entry.regex ? 'regex' : 'domain',
		};
		this._draftIndex = index;
		this._draftIsNew = false;
		// The persisted entry the draft is layered over; reconciliation tracks it (willUpdate)
		this._draftBaseline = { ...entry };
		this._recentWrites = [];
	}

	/**
	 * Updates the draft and persists it when it would survive the consumer. The draft is
	 * a staged edit over the persisted entry; a not-yet-valid edit is held locally while
	 * config keeps whatever is live, and a new row is only promoted once its write lands.
	 */
	private async commit(patch: Partial<RemoteDraft>): Promise<void> {
		if (this._draft == null || this._draftIndex == null) return;

		const startIndex = this._draftIndex;
		const draft: RemoteDraft = { ...this._draft, ...patch };
		this._draft = draft;

		if (!isPersistable(draft)) {
			// Not yet valid — hold the edit locally (the editor body shows what's still
			// live and that the edit is unsaved); don't write an entry the consumer would
			// silently drop
			return;
		}

		const projected = projectEntry(draft);

		if (this._draftIsNew) {
			const origin = this._draftOrigin;
			if (origin == null) return;

			// KEEP: one append in flight per new draft; the optimistic write grows `remotes`, so a second would append again
			const request = requestAppend(this._append, origin);
			this._append = request.state;
			if (request.action === 'coalesce') return;

			// Append at the current end, but only promote to a persisted row once the write
			// confirms — a failed/refused write leaves `_draftIsNew` set so the append block
			// keeps rendering the user's typed row instead of orphaning it out of every path.
			const targetIndex = this.remotes.length;
			const scope = this._state.scope.get();
			this._recentWrites = rememberWrite(this._recentWrites, projected, Date.now());
			const succeeded = Boolean(await this.actions?.applyRemoteRule(targetIndex, projected));
			const current = this._draftIsNew ? this._draftOrigin : undefined;
			const settled = settleAppend(this._append, origin, succeeded, current);
			this._append = settled.state;
			if (!settled.promote) return;

			this._draftIsNew = false;
			this._draftIndex = targetIndex;
			this._draftBaseline = projected;
			// KEEP: the rewrite uses this index, which belongs to the scope the append wrote to
			if (settled.rewrite && this._state.scope.get() === scope) {
				await this.commit({});
			}
			return;
		}

		this._recentWrites = rememberWrite(this._recentWrites, projected, Date.now());
		if (await this.actions?.applyRemoteRule(startIndex, projected)) {
			// KEEP: a request may have switched the open row mid-write; don't give it this row's baseline
			if (this._draftIndex !== startIndex) return;

			this._draftBaseline = projected;
		}
	}

	private setMatcherMode(mode: MatcherMode): void {
		if (this._draft == null || this._draft.matcherMode === mode) return;

		// Clear the now-inactive matcher so a switch can't persist both
		void this.commit(
			mode === 'regex' ? { matcherMode: mode, domain: undefined } : { matcherMode: mode, regex: undefined },
		);
	}

	private commitUrl(field: keyof RemotesUrlsConfig, value: string): void {
		if (this._draft == null) return;

		// Omit the key entirely when cleared (rather than writing an empty string) so an
		// optional URL template drops out and a required one reads as missing
		const { [field]: _removed, ...rest } = (this._draft.urls ?? {}) as Record<string, string>;
		const urls: Record<string, string> = value ? { ...rest, [field]: value } : rest;
		void this.commit({ urls: urls as unknown as RemotesUrlsConfig });
	}

	private removeRule(index: number): void {
		this._externalNotice = undefined;
		const editingThis = this._draftIndex === index && this._draft != null;
		const wasNew = this._draftIsNew;

		if (editingThis) {
			this._draft = undefined;
			this._draftIndex = undefined;
			this._draftIsNew = false;
			this._draftBaseline = undefined;
			this._recentWrites = [];
		} else if (this._draftIndex != null && index < this._draftIndex) {
			// A removal before the open row shifts its config index down by one; its
			// content is unchanged, so the baseline stays valid
			this._draftIndex -= 1;
		}

		// A never-persisted new row has no config entry to remove
		if (!(editingThis && wasNew)) {
			void this.actions?.removeRemote(index);
		}

		// The focused control is destroyed with the row — land on the row above, else the Add button
		void this.updateComplete.then(() => {
			const prev =
				index > 0
					? this.renderRoot.querySelector<HTMLElement>(`.rule[data-index="${index - 1}"] .rule__expander`)
					: null;
			(prev ?? this._addButton)?.focus();
		});
	}

	private renderSummary(entry: RemoteRuleDraft, index: number, expanded: boolean) {
		const typeLabel = typeLabels.get(entry.type) ?? entry.type;
		const matcher = entry.regex || entry.domain;
		const name = entry.name?.trim();

		return html`<div class="rule__summary">
			<button
				type="button"
				class="rule__expander"
				aria-expanded=${expanded ? 'true' : 'false'}
				aria-controls=${expanded ? `remote-${index}-editor` : nothing}
				aria-label=${
					expanded
						? l10n.t('Collapse {provider} remote', { provider: typeLabel })
						: l10n.t('Expand {provider} remote', { provider: typeLabel })
				}
				@click=${() => this.toggleExpand(index)}
			>
				<code-icon icon=${expanded ? 'chevron-down' : 'chevron-right'} aria-hidden="true"></code-icon>
			</button>
			<span class="rule__title">
				<span class="rule__title-type" dir="auto">${name || typeLabel}</span>
				${
					matcher
						? html`<span class="rule__title-matcher"> — <code dir="ltr">${matcher}</code></span>`
						: html`<span class="rule__title-unset"> ${l10n.t('— no matcher yet')}</span>`
				}
			</span>
			<button
				type="button"
				class="rule__delete"
				aria-label=${l10n.t('Delete {name} remote', { name: name || typeLabel })}
				title=${l10n.t('Delete remote')}
				@click=${() => this.removeRule(index)}
			>
				<code-icon icon="close" aria-hidden="true"></code-icon>
			</button>
		</div>`;
	}

	private renderEditor(draft: RemoteDraft, index: number) {
		const isCustom = draft.type === 'Custom';
		const isRegex = draft.matcherMode === 'regex';
		const matcherValue = isRegex ? (draft.regex ?? '') : (draft.domain ?? '');
		const matcherMissing = !matcherValue;
		const regexBroken = isRegex && draft.regex != null && draft.regex.length > 0 && !regexCompiles(draft.regex);
		const regexMissingGroups =
			isRegex &&
			draft.regex != null &&
			draft.regex.length > 0 &&
			!regexBroken &&
			countCaptureGroups(draft.regex) < 2;
		const serverStyleDomain = draft.matcherMode === 'domain' && serverStyleTypes.has(draft.type);
		const typeLabel = typeLabels.get(draft.type) ?? draft.type;
		const urlsIncomplete = isCustom && !urlsComplete(draft.urls);

		// Config is the source of truth for what's live. When the saved entry backing
		// this row still resolves in the consumer, an invalid in-progress edit doesn't
		// take anything offline — the saved matcher stays live until the edit is valid,
		// so say that honestly instead of the (untrue) "this entry is ignored" line.
		const saved = this._draftIsNew ? undefined : this.remotes[index];
		const savedMatcher = saved?.regex || saved?.domain;
		const editShadowsLive = !isPersistable(draft) && isEntryLive(saved);

		return html`<div class="rule__editor" id="remote-${index}-editor">
			<div class="field rule__type">
				<label class="field__label" for="remote-${index}-type">${l10n.t('Provider type')}</label>
				<gl-select
					id="remote-${index}-type"
					label=${l10n.t('Provider type')}
					.options=${typeOptions}
					.value=${draft.type}
					@gl-change-value=${(e: Event) =>
						this.commit({ type: (e.target as HTMLElement & { value: string }).value as CustomRemoteType })}
				></gl-select>
			</div>

			<div class="field">
				<span class="field__label">${l10n.t('Match remotes by')}</span>
				<div class="field__row">
					<gl-segmented-control
						label=${l10n.t('Matcher type')}
						.options=${matcherModeOptions}
						.value=${draft.matcherMode}
						@gl-change-value=${(e: Event) =>
							this.setMatcherMode((e.target as HTMLElement & { value: string }).value as MatcherMode)}
					></gl-segmented-control>
					<input
						class="${matcherMissing || regexBroken ? 'invalid' : ''}"
						type="text"
						dir="ltr"
						spellcheck="false"
						placeholder=${isRegex ? '\\bgit\\.example\\.com\\b' : 'git.example.com'}
						aria-label=${isRegex ? l10n.t('Match regex') : l10n.t('Match domain')}
						.value=${matcherValue}
						@blur=${(e: FocusEvent) =>
							this.commit(
								isRegex
									? { regex: (e.target as HTMLInputElement).value }
									: { domain: (e.target as HTMLInputElement).value },
							)}
					/>
				</div>
				${
					editShadowsLive
						? html`<p class="notice notice--hint">
								<code-icon icon="info" aria-hidden="true"></code-icon>
								<span
									>${localizedContent(
										l10n.t(
											'Unsaved changes — the saved matcher {matcher} stays in effect until this edit is valid.',
										),
										{ matcher: html`<code dir="ltr">${savedMatcher}</code>` },
									)}</span
								>
							</p>`
						: matcherMissing
							? html`<p class="notice notice--hint">
									<code-icon icon="info" aria-hidden="true"></code-icon>
									<span
										>${
											isRegex
												? l10n.t(
														'Add a regex to match remotes — until then this entry is ignored.',
													)
												: l10n.t(
														'Add a domain to match remotes — until then this entry is ignored.',
													)
										}</span
									>
								</p>`
							: nothing
				}
				${
					regexBroken
						? html`<p class="notice notice--warning">
								<code-icon icon="warning" aria-hidden="true"></code-icon>
								<span
									>${l10n.t(
										"This regular expression isn't valid, so this remote is ignored until it's fixed.",
									)}</span
								>
							</p>`
						: nothing
				}
				${
					regexMissingGroups
						? html`<p class="notice notice--hint">
								<code-icon icon="info" aria-hidden="true"></code-icon>
								<span
									>${l10n.t(
										"Without two capture groups, this regex is only used to match a remote's domain. To match the full remote URL, capture the domain in the first group and the path in the second.",
									)}</span
								>
							</p>`
						: nothing
				}
				${
					serverStyleDomain
						? html`<p class="notice notice--hint">
								<code-icon icon="info" aria-hidden="true"></code-icon>
								<span
									>${l10n.t(
										'Self-hosted {provider} URLs are usually path-based — a plain domain may not match. Consider a regex that captures the domain and path.',
										{ provider: typeLabel },
									)}</span
								>
							</p>`
						: nothing
				}
			</div>

			<div class="subfields">
				<div class="field">
					<label class="field__label" for="remote-${index}-name">${l10n.t('Name (optional)')}</label>
					<input
						id="remote-${index}-name"
						type="text"
						spellcheck="false"
						placeholder=${l10n.t('My Git host')}
						.value=${draft.name ?? ''}
						@blur=${(e: FocusEvent) =>
							this.commit({ name: (e.target as HTMLInputElement).value || undefined })}
					/>
				</div>
				<div class="field">
					<label class="field__label" for="remote-${index}-protocol">${l10n.t('Protocol (optional)')}</label>
					<input
						id="remote-${index}-protocol"
						type="text"
						dir="ltr"
						spellcheck="false"
						placeholder="https"
						.value=${draft.protocol ?? ''}
						@blur=${(e: FocusEvent) =>
							this.commit({ protocol: (e.target as HTMLInputElement).value || undefined })}
					/>
				</div>
			</div>

			<gl-checkbox
				.checked=${draft.ignoreSSLErrors === true || draft.ignoreSSLErrors === 'force'}
				@gl-change-value=${(e: Event) =>
					this.commit({
						ignoreSSLErrors: (e.target as HTMLElement & { checked: boolean }).checked ? true : undefined,
					})}
				>${l10n.t('Ignore SSL certificate errors')}</gl-checkbox
			>

			${isCustom ? this.renderUrls(draft, index, urlsIncomplete) : nothing}
		</div>`;
	}

	private renderUrls(draft: RemoteDraft, index: number, incomplete: boolean) {
		const started = Object.values(draft.urls ?? {}).some(v => typeof v === 'string' && v.trim() !== '');
		return html`<div class="urls">
			<span class="urls__heading">${l10n.t('URL templates')}</span>
			${
				incomplete
					? html`<p class="notice ${started ? 'notice--warning' : 'notice--hint'}">
							<code-icon icon=${started ? 'warning' : 'info'} aria-hidden="true"></code-icon>
							<span
								>${l10n.t(
									"Fill in every required URL template so this custom remote can resolve links — it isn't saved until they're complete.",
								)}</span
							>
						</p>`
					: nothing
			}
			${urlFields.map(f => {
				const value = (draft.urls as Record<string, string> | undefined)?.[f.key] ?? '';
				const invalid = f.required && incomplete && started && !value.trim();
				return html`<div class="field">
					<label class="field__label" for="remote-${index}-url-${f.key}">${f.label}</label>
					<input
						id="remote-${index}-url-${f.key}"
						class="${invalid ? 'invalid' : ''}"
						type="text"
						dir="ltr"
						spellcheck="false"
						.value=${value}
						@blur=${(e: FocusEvent) => this.commitUrl(f.key, (e.target as HTMLInputElement).value)}
					/>
					<span class="field__tokens"
						>${localizedContent(l10n.t('Tokens: {tokens}'), {
							tokens: f.tokens.map(t => html`<code dir="ltr">${t}</code> `),
						})}</span
					>
				</div>`;
			})}
		</div>`;
	}

	override render(): unknown {
		const remotes = this.remotes;
		const draftIndex = this._draftIndex;

		// For an open persisted row the summary renders from the persisted `entry` (the
		// source of truth for what's live) while only the editor body renders the staged
		// `_draft` — so an invalid in-progress edit can't misreport what's actually live.
		const rows = remotes.map((entry, i) =>
			this._draft != null && draftIndex === i
				? html`<div class="rule" data-index=${i}>
						${this.renderSummary(entry, i, true)}${this.renderEditor(this._draft, i)}
					</div>`
				: html`<div class="rule" data-index=${i}>${this.renderSummary(entry, i, false)}</div>`,
		);

		// A not-yet-persisted new row has no config entry — append it
		if (this._draftIsNew && this._draft != null && draftIndex != null && draftIndex >= remotes.length) {
			rows.push(
				html`<div class="rule" data-index=${draftIndex}>
					${this.renderSummary(this._draft, draftIndex, true)}${this.renderEditor(this._draft, draftIndex)}
				</div>`,
			);
		}

		return html`${
				this._externalNotice
					? html`<p class="notice notice--hint">
							<code-icon icon="info" aria-hidden="true"></code-icon>
							<span>${this._externalNotice}</span>
						</p>`
					: nothing
			}
			<div class="rules">${rows}</div>
			<p class="hint">
				${l10n.t(
					'Match your Git remotes to a provider so GitLens can open files, commits, branches, and pull requests on the right host — including self-hosted GitHub, GitLab, and Bitbucket Server. Use a domain to match a known provider, or a regex for advanced matching.',
				)}
			</p>
			<gl-button appearance="secondary" @click=${this.addDraftRule}>
				<code-icon icon="add" slot="prefix" aria-hidden="true"></code-icon>
				${l10n.t('Add remote')}
			</gl-button>`;
	}
}

/** True once `pattern` compiles the way the consumer builds it (`new RegExp(pattern, 'i')`, `matcher.ts:128`). */
function regexCompiles(pattern: string): boolean {
	try {
		new RegExp(pattern, 'i');
		return true;
	} catch {
		return false;
	}
}

/** Number of capture groups in `pattern`; the trailing `|` alternative always matches empty, so `exec` never returns null. */
function countCaptureGroups(pattern: string): number {
	return (new RegExp(`${pattern}|`, 'i').exec('')?.length ?? 1) - 1;
}
