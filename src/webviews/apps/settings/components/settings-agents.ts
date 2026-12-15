import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { srOnly } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { boxSizingBase, inlineCode, linkBase } from '@gitlens/components/components/styles/lit/base.css.js';
import { createCommandLink } from '../../../../system/commands.js';
import type { AgentInfo, AIState } from '../../../rpc/services/types.js';
import type { GlButton } from '../../shared/components/button.js';
import { shouldShowKeplerBanner } from '../../shared/components/keplerBanner.utils.js';
import type { SettingsActions } from '../actions.js';
import type { SettingsState } from '../state.js';
import { settingsStateContext } from '../state.js';
import '../../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/popover.js';
import '@gitlens/components/components/overlays/tooltip.js';
import '../../shared/components/kepler-banner.js';
import '../../shared/components/skeleton-loader.js';
import '../../shared/components/radio/radio.js';

declare global {
	interface HTMLElementTagNameMap {
		['gl-settings-agents']: GlSettingsAgents;
	}
}

const kindOrder: AgentInfo['kind'][] = ['ide-chat', 'claude-extension', 'cli', 'editor'];
const kindLabels: Record<AgentInfo['kind'], string> = {
	'ide-chat': l10n.t('Chat'),
	'claude-extension': l10n.t('Extension'),
	cli: 'CLI',
	editor: l10n.t('Editors'),
};
const kindIcons: Record<AgentInfo['kind'], string> = {
	'ide-chat': 'comment-discussion',
	'claude-extension': 'claude',
	cli: 'terminal',
	editor: 'robot',
};

/** Splits an activation hint on the markdown-style backtick spans it is authored with: even indices
 *  are plain text, odd indices are the code spans. One split serves both the rendered form and the
 *  plain accessible name, so the convention is expressed once.
 *
 *  Deliberately local rather than shared with the host's `stripHintCodeMarkers`: the rendered form
 *  needs Lit, and `src/agents/utils/` is host-only per AGENTS.md — a webview may not import it. */
function splitHintCodeSpans(hint: string): string[] {
	return hint.split(/`([^`]+)`/g);
}

/** The hint with its code spans rendered as inline code. */
function renderHintWithInlineCode(hint: string): unknown[] {
	return splitHintCodeSpans(hint).map((part, i) =>
		i % 2 === 1 ? html`<span class="inline-code" dir="ltr">${part}</span>` : part,
	);
}

/** The hint as plain text, for an accessible name — the backticks would be read out literally. */
function hintPlainText(hint: string): string {
	return splitHintCodeSpans(hint).join('');
}

/**
 * The Agents settings table — one row per detected agent (Chat/Extension/CLI),
 * with a Default picker and, for CLI agents only, MCP/Hooks install controls.
 *
 * Mirrors `gl-settings-scm-views`' rows-grid + radio pattern; MCP/Hooks state
 * comes from the shared `agents` RPC signal rather than config settings.
 */
const pathMarker = '\u0000';

function renderWithPath(message: string, path: string): unknown {
	const [before, after = ''] = message.split(pathMarker);
	const segments = path.split('/');
	return html`${before}<code class="inline-code listing__path"
			>${segments.map((segment, i) => (i < segments.length - 1 ? html`${segment}/<wbr />` : segment))}</code
		>${after}`;
}

@customElement('gl-settings-agents')
export class GlSettingsAgents extends SignalWatcher(LitElement) {
	static override styles = [
		boxSizingBase,
		inlineCode,
		linkBase,
		srOnly,
		css`
			:host {
				display: block;
				--status-color--connected: var(--gl-color-feedback-success-quiet-fg);
			}

			.rows {
				display: grid;
				grid-template-columns: 1fr auto auto auto;
				gap: var(--gl-space-4) var(--gl-space-16);
				align-items: center;
			}

			.header {
				display: contents;
			}

			.header span {
				padding-block-end: var(--gl-space-4);
				font-size: 1.1rem;
				font-weight: var(--gl-font-weight-semibold);
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.04em;
				border-block-end: var(--gl-border-width) solid var(--gl-color-divider-base);
			}

			.header__col,
			.cell {
				justify-self: center;
				text-align: center;
			}

			.cell__button {
				--button-padding-inline: var(--gl-space-6);
			}

			.section {
				grid-column: 1 / -1;
				padding-block: var(--gl-space-8) var(--gl-space-2);
				font-size: 1.05rem;
				font-weight: var(--gl-font-weight-semibold);
				color: var(--vscode-descriptionForeground);
				text-transform: uppercase;
				letter-spacing: 0.04em;
			}

			.row {
				display: contents;
			}

			.row__agent {
				display: flex;
				gap: var(--gl-space-8);
				align-items: center;
				padding-block: var(--gl-space-6);
			}

			.row__agent code-icon {
				flex: none;
				color: var(--vscode-descriptionForeground);
			}

			.row--dimmed .row__agent {
				color: var(--vscode-disabledForeground);
			}

			.row--dimmed .row__agent code-icon {
				color: var(--vscode-disabledForeground);
			}

			.row__not-detected {
				font-size: 1rem;
				font-weight: var(--gl-font-weight-regular);
			}

			.cell__status {
				display: inline-flex;
				gap: 0.4rem;
				align-items: center;
				font-size: 1.15rem;
				color: var(--status-color--connected);
			}

			.cell__dash {
				color: var(--vscode-disabledForeground);
			}

			.cell__status-icon--warning {
				color: var(--gl-color-feedback-warning-quiet-fg);
				cursor: help;
			}

			/* Sized so the activation hint wraps to a readable measure instead of one long line —
			   the popover would otherwise size itself to the whole sentence. */
			.activation-popover {
				display: flex;
				flex-direction: column;
				gap: var(--gl-space-8);
				align-items: flex-start;
				max-width: 30rem;
			}

			gl-radio {
				justify-self: center;
			}

			.note {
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

			.note code-icon {
				flex: none;
				margin-block-start: var(--gl-space-2);
			}

			.error {
				display: flex;
				gap: var(--gl-space-8);
				align-items: center;
				padding: var(--gl-space-10) var(--gl-space-12);
				font-size: 1.2rem;
				color: var(--gl-color-feedback-danger-fg);
				background-color: var(--gl-color-feedback-danger-bg);
				border: var(--gl-border-width) solid var(--gl-color-feedback-danger-border);
				border-radius: var(--gl-radius-md);
			}

			.error span {
				flex: 1;
			}

			.listing--paused {
				display: flex;
				flex-wrap: wrap;
				gap: var(--gl-space-8);
				align-items: center;
				padding: var(--gl-space-10) var(--gl-space-12);
				margin-block-end: var(--gl-space-12);
				font-size: 1.2rem;
				line-height: 1.5;
				color: var(--gl-color-feedback-warning-fg);
				background-color: var(--gl-color-feedback-warning-bg);
				border: var(--gl-border-width) solid var(--gl-color-feedback-warning-border);
				border-radius: var(--gl-radius-md);
			}

			.listing--paused > code-icon {
				flex: none;
			}

			.listing__message {
				flex: 1;
				min-width: 20rem;
			}

			.listing__path {
				overflow-wrap: anywhere;
			}
		`,
	];

	@consume({ context: settingsStateContext })
	private _state!: SettingsState;

	@property({ attribute: false })
	actions?: SettingsActions;

	@state()
	private _listingRetry: 'idle' | 'busy' | 'failed' = 'idle';

	@query('.listing__retry')
	private _listingRetryButton?: GlButton;

	private get ai(): AIState | undefined {
		return this._state.aiState.get();
	}

	private get agents(): AgentInfo[] | undefined {
		return this._state.agents.get();
	}

	private get defaultAgentId(): string | undefined {
		return this._state.getSettingValue<string>('ai.defaultAgent');
	}

	override render(): unknown {
		const walkthrough = this._state.walkthrough.get();
		const showKeplerBanner = shouldShowKeplerBanner({
			progress: walkthrough?.main,
			onboardingOptedOut: walkthrough?.onboardingOptedOut,
			keplerInstalled: walkthrough?.kepler.installed,
			orgDisabledAi: this.ai != null && !this.ai.orgEnabled,
		});

		return html`${
			showKeplerBanner
				? html`<gl-kepler-banner
						source="settings"
						?installable=${walkthrough?.kepler.installable === true}
						.notInstallableReason=${walkthrough?.kepler.notInstallableReason}
						?installing=${walkthrough?.kepler.installing === true}
					></gl-kepler-banner>`
				: nothing
		}${this.ai?.enabled && this.ai.orgEnabled ? this.renderClaudeLiveListing() : nothing}${this.renderAgents()}`;
	}

	private renderAgents(): unknown {
		const ai = this.ai;
		if (ai == null) {
			if (this._state.serviceErrors.get().ai) return this.renderError(l10n.t('Couldn’t load AI status.'));
			return html`<skeleton-loader lines="4"></skeleton-loader>`;
		}

		if (!ai.orgEnabled) {
			return html`<p class="note">
				<code-icon icon="org" aria-hidden="true"></code-icon>
				<span>${l10n.t('AI features have been disabled by your GitKraken admin.')}</span>
			</p>`;
		}

		if (!ai.enabled) {
			return html`<p class="note">
				<code-icon icon="info" aria-hidden="true"></code-icon>
				<span
					>${l10n.t(
						'AI features are currently disabled — enable them in the AI settings to configure agents.',
					)}</span
				>
			</p>`;
		}

		const agents = this.agents;
		if (agents == null) {
			if (this._state.serviceErrors.get().agents) return this.renderError(l10n.t('Couldn’t load agents.'));
			return html`<skeleton-loader lines="4"></skeleton-loader>`;
		}

		if (agents.length === 0) {
			return html`<p class="note">
				<code-icon icon="info" aria-hidden="true"></code-icon>
				<span
					>${l10n.t(
						'No agents detected. Install a supported chat, extension, or CLI agent to configure it here.',
					)}</span
				>
			</p>`;
		}

		return html`<div class="rows">
			<div class="header">
				<span>${l10n.t('Agent')}</span>
				<gl-tooltip content=${l10n.t('The agent GitLens uses by default for AI features')}
					><span class="header__col">${l10n.t('Default')}</span></gl-tooltip
				>
				<gl-tooltip
					content=${l10n.t(
						"GitKraken's MCP server gives this agent access to GitLens tools and repository context",
					)}
					><span class="header__col">MCP</span></gl-tooltip
				>
				<gl-tooltip
					content=${l10n.t("GitKraken hooks let GitLens track this agent's sessions and coordinate permissions")}
					><span class="header__col">${l10n.t('Hooks')}</span></gl-tooltip
				>
			</div>
			${kindOrder.map(kind =>
				this.renderSection(
					kind,
					agents.filter(a => a.kind === kind),
				),
			)}
		</div>`;
	}

	private renderClaudeLiveListing() {
		const listing = this._state.claudeLiveListing.get();
		const paused = listing?.paused === true ? listing : undefined;
		const busy = this._listingRetry === 'busy';

		return html`<div class=${paused != null ? 'listing--paused' : ''}>
			${paused != null ? html`<code-icon icon="warning" aria-hidden="true"></code-icon>` : nothing}
			<span class="listing__message" role="status"
				>${
					paused != null
						? html`${renderWithPath(l10n.t("Live Claude Code session status is paused because {0} didn't respond.", pathMarker), paused.path)}${
								this._listingRetry === 'failed'
									? html` ${renderWithPath(l10n.t("{0} still didn't respond.", pathMarker), paused.path)}`
									: nothing
							}`
						: nothing
				}</span
			>
			${
				paused != null
					? html`<gl-button
								class="listing__retry"
								appearance="secondary"
								?disabled=${busy}
								@click=${() => void this.retryClaudeLiveListing()}
								>${busy ? html`<code-icon icon="loading" modifier="spin" aria-hidden="true"></code-icon> ` : nothing}${l10n.t('Try Again')}</gl-button
							>${
								paused.canOpenPrivacySettings
									? html`<gl-button
											appearance="secondary"
											@click=${() => void this.actions?.openPrivacySecuritySettings()}
											>${l10n.t('Open Privacy & Security')}</gl-button
										>`
									: nothing
							}`
					: nothing
			}
		</div>`;
	}

	private async retryClaudeLiveListing(): Promise<void> {
		if (this.actions == null || this._listingRetry === 'busy') return;

		const hadFocus = this.shadowRoot?.activeElement === this._listingRetryButton;
		this._listingRetry = 'busy';
		const recovered = await this.actions.retryClaudeLiveListing();
		this._listingRetry = recovered ? 'idle' : 'failed';
		if (recovered || !hadFocus) return;

		await this.updateComplete;
		await this._listingRetryButton?.updateComplete;
		this._listingRetryButton?.focus();
	}

	private renderSection(kind: AgentInfo['kind'], list: AgentInfo[]) {
		if (list.length === 0) return nothing;
		return html`<div class="section">${kindLabels[kind]}</div>
			${list.map(a => this.renderRow(a))}`;
	}

	private renderRow(agent: AgentInfo) {
		const isEditor = agent.kind === 'editor';
		const notDetected = agent.detected === false;
		const isDefault = this.defaultAgentId === agent.id;
		return html`<div class="row ${notDetected ? 'row--dimmed' : ''}">
			<span class="row__agent">
				<code-icon icon=${kindIcons[agent.kind]} aria-hidden="true"></code-icon>
				<span>${agent.label}</span>
				${
					notDetected
						? html`<span class="cell__dash row__not-detected">${l10n.t('Not detected')}</span>`
						: nothing
				}
			</span>
			${
				notDetected
					? html`<span class="cell">${this.renderDash(l10n.t('Not detected'))}</span>`
					: isEditor
						? html`<span class="cell"></span>`
						: html`<gl-radio .checked=${isDefault} @click=${() => this.setDefault(agent.id)}>
								<span class="sr-only"
									>${l10n.t('Set {agent} as the default agent', { agent: agent.label })}</span
								>
							</gl-radio>`
			}
			<span class="cell"
				>${notDetected ? this.renderDash(l10n.t('Not detected')) : this.renderMcpCell(agent)}</span
			>
			<span class="cell"
				>${notDetected ? this.renderDash(l10n.t('Not detected')) : this.renderHooksCell(agent)}</span
			>
		</div>`;
	}

	private setDefault(id: string): void {
		void this.actions?.applyValue('ai.defaultAgent', id);
	}

	private renderMcpCell(agent: AgentInfo) {
		if (agent.kind === 'editor' || agent.kind === 'ide-chat') return this.renderEditorMcpCell();

		// The Claude Code Extension runs on the Claude Code CLI — reflect the CLI's install state read-only;
		// the actual install/uninstall controls live on the CLI row.
		if (agent.kind === 'claude-extension') {
			return agent.mcp?.installed
				? this.renderInstalledViaCli()
				: this.renderDash(l10n.t('GitKraken MCP not installed via the Claude Code CLI'));
		}

		const mcp = agent.mcp;
		if (agent.kind !== 'cli' || mcp == null || !mcp.supported) {
			return this.renderDash(l10n.t('MCP not available'));
		}
		if (mcp.installed) {
			return this.renderInstalled(
				createCommandLink<{ agentId: string; source: string }>('gitlens.ai.mcp.uninstallForAgent', {
					agentId: agent.id,
					source: 'settings',
				}),
				l10n.t('Uninstall GitKraken MCP for {agent}', { agent: agent.label }),
			);
		}
		return html`<gl-button
			class="cell__button"
			appearance="secondary"
			href="${createCommandLink<{ agentId: string; source: string }>('gitlens.ai.mcp.installForAgent', {
				agentId: agent.id,
				source: 'settings',
			})}"
			aria-label=${l10n.t('Install GitKraken MCP for {agent}', { agent: agent.label })}
			tooltip=${l10n.t('Install GitKraken MCP for {agent}', { agent: agent.label })}
			><code-icon icon="plug" aria-hidden="true"></code-icon
		></gl-button>`;
	}

	private renderEditorMcpCell() {
		const mcp = this.ai?.mcp;
		if (mcp == null || !mcp.capable) {
			return this.renderDash(l10n.t('GitKraken MCP is not available in this editor'));
		}

		if (mcp.bundled) {
			return html`<span class="cell__status">
				<gl-tooltip content=${l10n.t('GitKraken MCP is available in this editor')}
					><code-icon
						icon="check"
						aria-label=${l10n.t('GitKraken MCP is available in this editor')}
					></code-icon
				></gl-tooltip>
				<gl-button
					class="cell__button"
					appearance="secondary"
					aria-label=${l10n.t('Disable the bundled GitKraken MCP server for this editor')}
					tooltip=${l10n.t('Disable the bundled GitKraken MCP server for this editor')}
					@click=${() => this.actions?.applyValue('gitkraken.mcp.autoEnabled', false)}
					><code-icon icon="gl-unplug" aria-hidden="true"></code-icon
				></gl-button>
			</span>`;
		}
		return html`<gl-button
			class="cell__button"
			appearance="secondary"
			aria-label=${l10n.t('Enable the bundled GitKraken MCP server for this editor')}
			tooltip=${l10n.t('Enable the bundled GitKraken MCP server for this editor')}
			@click=${() => this.actions?.applyValue('gitkraken.mcp.autoEnabled', true)}
			><code-icon icon="plug" aria-hidden="true"></code-icon
		></gl-button>`;
	}

	/** The activation warning: a popover rather than a tooltip, because its content is actionable.
	 *  A tooltip closes as soon as the pointer leaves its anchor, so a link inside one is
	 *  unreachable; `gl-popover` keeps the content hoverable, which is why every other actionable
	 *  overlay in the webviews uses it. */
	private renderManualActivation(hint: string, startSession?: { href: string; agentLabel: string }) {
		return html`<gl-popover>
			<code-icon
				slot="anchor"
				class="cell__status-icon--warning"
				icon="warning"
				tabindex="0"
				aria-label="${hintPlainText(hint)}"
			></code-icon>
			<div slot="content" class="activation-popover">
				<span>${renderHintWithInlineCode(hint)}</span>
				${
					startSession != null
						? html`<gl-button
								appearance="secondary"
								href="${startSession.href}"
								aria-label=${l10n.t('Start {agent} Session', { agent: startSession.agentLabel })}
								>${l10n.t('Start {agent} Session', { agent: startSession.agentLabel })}</gl-button
							>`
						: nothing
				}
			</div>
		</gl-popover>`;
	}

	private renderInstalled(
		uninstallHref: string,
		uninstallLabel: string,
		manualActivationHint?: string,
		startSession?: { href: string; agentLabel: string },
	) {
		return html`<span class="cell__status">
			<gl-tooltip content=${l10n.t('Installed')}
				><code-icon icon="check" aria-label=${l10n.t('Installed')}></code-icon
			></gl-tooltip>
			${manualActivationHint != null ? this.renderManualActivation(manualActivationHint, startSession) : nothing}
			<gl-button
				class="cell__button"
				appearance="secondary"
				href="${uninstallHref}"
				aria-label="${uninstallLabel}"
				tooltip="${uninstallLabel}"
				><code-icon icon="gl-unplug" aria-hidden="true"></code-icon
			></gl-button>
		</span>`;
	}

	/** Read-only installed check for state managed elsewhere (e.g. the Claude Code Extension reflecting
	 *  the Claude Code CLI) — no uninstall control, since it isn't managed from this row. */
	private renderInstalledViaCli() {
		return html`<span class="cell__status">
			<gl-tooltip content=${l10n.t('Installed via Claude Code CLI')}
				><code-icon icon="check" aria-label=${l10n.t('Installed via Claude Code CLI')}></code-icon
			></gl-tooltip>
		</span>`;
	}

	private renderHooksCell(agent: AgentInfo) {
		const hooks = agent.hooks;
		// The Claude Code Extension reflects the Claude Code CLI's hooks state read-only (managed on the CLI row).
		if (agent.kind === 'claude-extension') {
			return hooks?.installed
				? this.renderInstalledViaCli()
				: this.renderDash(l10n.t('GitKraken hooks not installed via the Claude Code CLI'));
		}

		if (
			(agent.kind !== 'cli' && agent.kind !== 'editor' && agent.kind !== 'ide-chat') ||
			hooks == null ||
			!hooks.supported
		) {
			return this.renderDash(l10n.t('Hooks not available'));
		}

		const agentId = agent.hooksAgentId ?? agent.id;
		if (hooks.installed) {
			// The "start a session" action needs a `cli:${name}` descriptor id to hand `startAgentSession`
			// — `agent.id` IS that id for a CLI row, but for an IDE-host row (e.g. `ide-chat`) it is not,
			// which is exactly why `hooksAgentId` exists above. No agent has a hint on a non-CLI row
			// today, but gate on `kind` anyway so that stays true if one shows up later.
			const startSession =
				hooks.manualActivation != null && agent.kind === 'cli'
					? {
							href: createCommandLink<{ agentId: string }>('gitlens.startAgentSession', {
								agentId: agent.id,
							}),
							agentLabel: agent.label,
						}
					: undefined;
			return this.renderInstalled(
				createCommandLink<{ agentId: string; source: string }>('gitlens.agents.uninstallHooksForAgent', {
					agentId: agentId,
					source: 'settings',
				}),
				l10n.t('Uninstall GitKraken Hooks for {agent}', { agent: agent.label }),
				hooks.manualActivation,
				startSession,
			);
		}
		return html`<gl-button
			class="cell__button"
			appearance="secondary"
			href="${createCommandLink<{ agentId: string; source: string }>('gitlens.agents.installHooksForAgent', {
				agentId: agentId,
				source: 'settings',
			})}"
			aria-label=${l10n.t('Install GitKraken Hooks for {agent}', { agent: agent.label })}
			tooltip=${l10n.t('Install GitKraken Hooks for {agent}', { agent: agent.label })}
			><code-icon icon="plug" aria-hidden="true"></code-icon
		></gl-button>`;
	}

	private renderDash(label: string) {
		return html`<span class="cell__dash" aria-label=${label}>—</span>`;
	}

	private renderError(message: string) {
		return html`<div class="error" role="alert">
			<code-icon icon="error" aria-hidden="true"></code-icon>
			<span>${message}</span>
			<gl-button appearance="secondary" @click=${() => void this.actions?.loadSharedServices()}
				>${l10n.t('Retry')}</gl-button
			>
		</div>`;
	}
}
