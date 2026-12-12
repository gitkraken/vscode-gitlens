import type { Remote } from '@eamodio/supertalk';
import * as l10n from '@vscode/l10n';
import type { TemplateResult } from 'lit';
import { css, html } from 'lit';
import type { GraphServices } from '../../../../plus/graph/graphService.js';
import type { GraphComponentConfig } from '../../../../plus/graph/protocol.js';
import { notifyService } from '../../../shared/actions/rpc.js';
import { getAutoFetchIntervalHint } from './gitActions.utils.js';
import '../../../shared/components/button.js';
import '../../../shared/components/checkbox/checkbox.js';
import '@gitlens/components/components/codeIcon.js';

export const autoFetchRowStyles = css`
	.footer__row {
		display: flex;
		gap: var(--gl-space-4);
		align-items: center;
		min-height: 2.4rem;
		padding-block: 0;
		padding-inline: var(--gl-space-8) var(--gl-space-4);
	}

	.footer__row gl-checkbox {
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: var(--gl-font-md);
		--checkbox-foreground: currentcolor;
		--checkbox-background: var(--vscode-checkbox-selectBackground);
		--checkbox-border: var(--vscode-checkbox-selectBorder);
		--checkbox-hover-background: var(--vscode-checkbox-selectBackground);
	}

	.footer__label {
		display: inline-flex;
		flex: 1;
		gap: var(--gl-space-4);
		align-items: center;
		min-width: 0;
	}

	.footer__row gl-button {
		flex: none;
		--button-padding: 0.2rem;
		--button-foreground: var(--gl-color-action-quiet-fg);
		--button-hover-background: var(--gl-color-action-quiet-bg-hover);

		opacity: 0.7;
	}

	.footer__row gl-button:hover {
		opacity: 1;
	}

	.footer__hint {
		padding-block: 0 var(--gl-space-4);
		padding-inline: 2.6rem var(--gl-space-8);
		font-size: var(--gl-font-sm);
		color: var(--vscode-descriptionForeground);
	}
`;

export function sendAutoFetchEnabled(services: Remote<GraphServices> | undefined, enabled: boolean): void {
	if (services == null) return;

	notifyService(services.configuration, 'configuration/update', svc => svc.update({ autoFetchEnabled: enabled }));
}

export function renderAutoFetchRow(
	config: GraphComponentConfig | undefined,
	onToggle: (e: CustomEvent) => void,
	options?: { menuItem?: boolean },
): TemplateResult {
	const mode = config?.autoFetchMode ?? 'off';
	const hint = getAutoFetchIntervalHint(mode, config?.autoFetchIntervalSeconds ?? 180);
	const ids = mode === 'vscode' ? '@id:git.autofetch @id:git.autofetchPeriod' : '@id:git.autofetchPeriod';
	const menuItem = options?.menuItem === true;

	// KEEP: no gl-tooltip on the cog; its body would cover the popover the user is reading
	const cog = html`<gl-button
		appearance="toolbar"
		density="compact"
		href=${`command:workbench.action.openSettings?${encodeURIComponent(`"${ids}"`)}`}
		aria-label=${l10n.t('Open Git Auto-fetch Settings')}
		?data-menu-item=${menuItem}
	>
		<code-icon icon="gear"></code-icon>
	</gl-button>`;

	return html`<div class="footer__row">
			${
				mode === 'vscode'
					? html`<span class="footer__label"
							><code-icon icon="check" aria-hidden="true"></code-icon>${l10n.t(
								'Auto-fetch handled by VS Code Git',
							)}</span
						>`
					: html`<gl-checkbox
							value="autoFetchEnabled"
							?checked=${mode === 'gitlens'}
							?data-menu-item=${menuItem}
							@gl-change-value=${onToggle}
							>${l10n.t('Auto-fetch')}</gl-checkbox
						>`
			}
			${cog}
		</div>
		<div class="footer__hint">${hint}</div>`;
}
