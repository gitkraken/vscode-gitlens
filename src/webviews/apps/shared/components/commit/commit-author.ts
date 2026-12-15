import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { CommitAgent } from '@gitlens/git/models/commitAgent.js';
import { formatDate, fromNow } from '@gitlens/utils/date.js';
import type { CommitSignatureShape } from '../../../../commitDetails/protocol.js';
import { agentProviderIcon, getCommitAgentRoleText } from '../../agentUtils.js';
import { dateConverter } from '../converters/date-converter.js';
import '@gitlens/components/components/codeIcon.js';
import '@gitlens/components/components/overlays/popover.js';
import './signature-badge.js';
import './signature-details.js';

@customElement('gl-commit-author')
export class GlCommitAuthor extends LitElement {
	static override styles = css`
		:host {
			display: contents;
		}

		* {
			box-sizing: border-box;
		}

		.author {
			display: flex;
			flex-direction: row;
			gap: 0 var(--gl-space-6);
			align-items: center;
			cursor: pointer;
			border-radius: var(--gl-radius-sm);

			&:focus {
				outline: var(--gl-border-width) solid var(--gl-color-border-focus);
				outline-offset: 2px;
			}
		}

		a {
			color: var(--gl-color-action-link-fg);
			text-decoration: none;
		}

		.author-hover {
			display: flex;
			flex-direction: column;
			gap: var(--gl-space-6);
			align-items: center;
			justify-content: center;
			margin: var(--gl-space-6) var(--gl-space-2) var(--gl-space-2);
		}

		.author-hover img {
			max-width: 64px;
		}

		.avatar {
			width: var(--gl-avatar-size, 1.8rem);
		}

		.thumb {
			width: 100%;
			height: auto;
			vertical-align: middle;
			border-radius: var(--gl-radius-sm);
		}

		.name {
			flex: 1;
			overflow: hidden;
			text-overflow: ellipsis;
			font-size: var(--gl-font-base);
			white-space: nowrap;
		}

		.date {
			overflow: hidden;
			text-overflow: ellipsis;
			font-size: var(--gl-font-sm);
			line-height: 1.4;
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
		}

		:host([layout='stacked']) {
			display: inline-flex;
		}

		:host([layout='stacked']) .author {
			flex-wrap: wrap;
		}

		:host([layout='stacked']) .name-group {
			display: flex;
			flex: 1;
			flex-direction: column;
			gap: 0.1rem;
			min-width: 0;
		}

		gl-signature-badge {
			margin-inline-start: var(--gl-space-4);
			vertical-align: middle;
		}

		.agent-icon {
			--code-icon-size: 12px;

			flex: none;
			color: var(--gl-ai-accent-1);
			background: linear-gradient(
				135deg,
				var(--gl-ai-accent-1),
				var(--gl-ai-accent-2) 60%,
				var(--gl-ai-accent-3)
			);
			background-clip: text;
			-webkit-text-fill-color: transparent;
		}

		:host-context(.vscode-dark) .agent-icon,
		:host-context(.vscode-high-contrast:not(.vscode-high-contrast-light)) .agent-icon {
			--gl-ai-accent-1: #aa7ff3;
		}

		@media (forced-colors: active) {
			.agent-icon {
				color: CanvasText;
				background: none;
				-webkit-text-fill-color: currentcolor;
			}
		}

		.agents {
			display: flex;
			flex-direction: column;
			gap: var(--gl-space-4);
		}

		.agents-heading {
			font-size: var(--gl-font-sm);
			font-weight: var(--gl-font-weight-semibold);
			color: var(--vscode-descriptionForeground);
			text-transform: uppercase;
		}

		.agent-row {
			display: flex;
			gap: var(--gl-space-6);
			align-items: center;
		}

		.agent-source {
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
		}

		.popover-content {
			display: flex;
			flex-direction: column;
			gap: 0.75rem;
		}

		.author-info {
			display: flex;
			gap: 0.625rem;
			align-items: center;
		}

		.author-avatar {
			flex-shrink: 0;
			width: 32px;
			height: 32px;
			border-radius: var(--gl-radius-lg);
		}

		.author-details {
			display: flex;
			flex: 1;
			flex-direction: column;
			gap: 0;
			min-width: 0;
			line-height: normal;
		}

		.author-name-text {
			overflow: hidden;
			text-overflow: ellipsis;
			font-weight: 500;
			color: var(--vscode-foreground);
			text-align: match-parent;
			text-align: -webkit-match-parent;
			white-space: nowrap;
		}

		.author-name-text > [dir]:dir(rtl),
		:host(:dir(rtl)) .author-name-text > [dir] {
			display: inline-block;
			max-width: 100%;
			overflow: hidden;
			text-overflow: ellipsis;
			vertical-align: text-bottom;
		}

		.author-email {
			font-weight: var(--gl-font-weight-regular);
			color: var(--vscode-descriptionForeground);

			a {
				display: inline-block;
				max-width: 100%;
				overflow: hidden;
				text-overflow: ellipsis;
				vertical-align: bottom;
				white-space: nowrap;
			}

			a:focus {
				outline: var(--gl-border-width) solid var(--gl-color-border-focus);
				outline-offset: 2px;
			}
		}

		.popover-dates {
			display: flex;
			flex-direction: column;
			gap: 0;
			font-size: 1.15rem;
			color: var(--vscode-descriptionForeground);
		}

		.popover-date {
			white-space: nowrap;
		}

		.avatar-with-overlay {
			position: relative;
			display: inline-block;
			width: var(--gl-avatar-size, 1.8rem);
			height: var(--gl-avatar-size, 1.8rem);
		}

		.avatar-with-overlay .thumb {
			width: 100%;
			height: 100%;
		}

		.thumb-overlay {
			position: absolute;
			inset-inline-end: -2px;
			bottom: -2px;
			width: 45%;
			height: 45%;
			object-fit: cover;
			border: 1.5px solid var(--gl-color-surface-aside);
			border-radius: 50%;
		}

		.thumb-overlay--icon {
			display: flex;
			align-items: center;
			justify-content: center;
			color: var(--vscode-descriptionForeground);
			background-color: var(--gl-color-surface-aside);
		}

		.committer-label {
			font-size: 0.9em;
			font-weight: var(--gl-font-weight-regular);
			color: var(--vscode-descriptionForeground);
		}
	`;

	@property()
	avatarUrl = 'https://www.gravatar.com/avatar/?s=64&d=robohash';

	@property()
	committerEmail?: string;

	@property()
	committerAvatarUrl?: string;

	@property()
	committerName?: string;

	@property()
	email?: string;

	@property()
	name = '';

	/** Raw (unformatted) author name for comparison with committer. Falls back to `name` if not set. */
	@property({ attribute: 'author-name' })
	authorName?: string;

	@property({ type: Boolean, attribute: 'show-avatar', reflect: true })
	showAvatar = false;

	@property({ type: Boolean, attribute: 'show-signature', reflect: true })
	showSignature = true;

	@property({ type: Object })
	signature?: CommitSignatureShape;

	@property({ type: Array })
	agents?: CommitAgent[];

	/** Forwarded to the signature details so an unverified SSH signer can be added to this repo's allowed_signers. */
	@property({ type: String })
	repoPath?: string;

	@property({ reflect: true })
	layout?: 'stacked';

	@property({ converter: dateConverter() })
	authorDate?: Date;

	@property({ converter: dateConverter() })
	committerDate?: Date;

	@property()
	dateFormat?: string;

	@property()
	dateStyle: 'relative' | 'absolute' = 'relative';

	private formatDateLabel(date: Date): string {
		return this.dateStyle === 'relative'
			? fromNow(date)
			: formatDate(date, this.dateFormat ?? 'MMMM Do, YYYY h:mma');
	}

	private formatDateFull(date: Date): string {
		return formatDate(date, this.dateFormat ?? 'MMMM Do, YYYY h:mma');
	}

	private get hasDistinctCommitter(): boolean {
		const authorName = this.authorName ?? this.name;
		return (
			(this.committerName != null && this.committerName !== authorName) ||
			(this.committerEmail != null && this.committerEmail?.toLowerCase() !== this.email?.toLowerCase())
		);
	}

	private renderAvatar() {
		if (this.showAvatar && this.avatarUrl?.length) {
			if (this.hasDistinctCommitter) {
				return html`<span class="avatar-with-overlay">
					<img class="thumb" src="${this.avatarUrl}" alt="${this.name}" />
					${
						this.committerAvatarUrl?.length
							? html`<img
									class="thumb-overlay"
									src="${this.committerAvatarUrl}"
									alt="${this.committerName ?? ''}"
								/>`
							: html`<code-icon
									class="thumb-overlay thumb-overlay--icon"
									icon="person"
									size="10"
								></code-icon>`
					}
				</span>`;
			}
			return html`<img class="thumb" src="${this.avatarUrl}" alt="${this.name}" />`;
		}
		return html`<code-icon icon="person" size="18"></code-icon>`;
	}

	private renderSignatureBadge() {
		if (this.signature == null || !this.showSignature) return nothing;

		return html`<gl-signature-badge
			.signature=${this.signature}
			.committerEmail=${this.committerEmail}
		></gl-signature-badge>`;
	}

	private renderAgentRoleWithBoldName(agent: CommitAgent) {
		const text = getCommitAgentRoleText(agent);
		const index = text.indexOf(agent.name);
		if (index === -1) return text;

		return html`${text.slice(0, index)}<strong>${agent.name}</strong>${text.slice(index + agent.name.length)}`;
	}

	private renderAgentsBlock() {
		const agents = this.agents;
		if (!agents?.length) return nothing;

		const hasCoauthor = agents.some(a => a.role === 'coauthor');
		const hasIdentity = agents.some(a => a.role !== 'coauthor');

		return html`<div class="agents">
			<div class="agents-heading">${l10n.t('AI assistance')}</div>
			${agents.map(
				a => html`<div class="agent-row">
					<code-icon class="agent-icon" icon=${agentProviderIcon(a.id)}></code-icon
					><span class="agent-name">${this.renderAgentRoleWithBoldName(a)}</span>
				</div>`,
			)}
			${
				hasIdentity
					? html`<div class="agent-source">${l10n.t("From the commit's author and committer")}</div>`
					: nothing
			}
			${
				hasCoauthor
					? html`<div class="agent-source">${l10n.t("From the commit's Co-authored-by trailers")}</div>`
					: nothing
			}
		</div>`;
	}

	private renderPopoverContent() {
		const hasDates = this.authorDate != null || this.committerDate != null;
		const datesMatch =
			this.authorDate != null &&
			this.committerDate != null &&
			Math.abs(this.authorDate.getTime() - this.committerDate.getTime()) < 30_000;
		const hasSignature = this.signature != null && this.showSignature;

		return html`
			<div class="popover-content">
				<div class="author-info">
					${
						this.avatarUrl?.length
							? html`<img class="author-avatar" src="${this.avatarUrl}" alt="${this.name}" />`
							: nothing
					}
					<div class="author-details">
						<div class="author-name-text" dir="auto">${this.name}</div>
						${
							this.email
								? html`<span class="author-email" dir="ltr"
										><a href="mailto:${this.email}">${this.email}</a></span
									>`
								: nothing
						}
					</div>
				</div>
				${
					this.hasDistinctCommitter
						? html`<div class="author-info">
								${
									this.committerAvatarUrl?.length
										? html`<img
												class="author-avatar"
												src="${this.committerAvatarUrl}"
												alt="${this.committerName}"
											/>`
										: nothing
								}
								<div class="author-details">
									<div class="author-name-text">
										<span dir="auto">${this.committerName}</span>
										<span class="committer-label">${l10n.t('(committer)')}</span>
									</div>
									${
										this.committerEmail
											? html`<span class="author-email" dir="ltr"
													><a href="mailto:${this.committerEmail}"
														>${this.committerEmail}</a
													></span
												>`
											: nothing
									}
								</div>
							</div>`
						: nothing
				}
				${this.renderAgentsBlock()}
				${
					hasSignature
						? html`<gl-signature-details
								.signature=${this.signature}
								.committerEmail=${this.committerEmail}
								.repoPath=${this.repoPath}
							></gl-signature-details>`
						: nothing
				}
				${
					hasDates
						? html`<div class="popover-dates">
								${
									datesMatch
										? html`<span class="popover-date"
												>${fromNow(this.committerDate!)}
												(${this.formatDateFull(this.committerDate!)})</span
											>`
										: html`${
												this.authorDate
													? html`<span class="popover-date"
															>${l10n.t('Authored {relativeDate} ({date})', { relativeDate: fromNow(this.authorDate), date: this.formatDateFull(this.authorDate) })}</span
														>`
													: nothing
											}
											${
												this.committerDate
													? html`<span class="popover-date"
															>${l10n.t('Committed {relativeDate} ({date})', { relativeDate: fromNow(this.committerDate), date: this.formatDateFull(this.committerDate) })}</span
														>`
													: nothing
											}`
								}
							</div>`
						: nothing
				}
			</div>
		`;
	}

	override render(): unknown {
		const dateLabel = this.authorDate ? this.formatDateLabel(this.authorDate) : undefined;

		return html`
			<gl-popover placement="bottom" trigger="hover click focus">
				<span slot="anchor" class="author" tabindex="0"
					><span class="avatar">${this.renderAvatar()}</span>${
						this.layout === 'stacked'
							? html`<span class="name-group"
									><span class="name" dir="auto">${this.name}${this.renderSignatureBadge()}</span
									>${dateLabel ? html`<span class="date"><span dir="auto">${dateLabel}</span></span>` : nothing}</span
								>`
							: html`<span class="name" dir="auto">${this.name}</span>${this.renderSignatureBadge()}`
					}</span
				>
				<div slot="content">${this.renderPopoverContent()}</div>
			</gl-popover>
		`;
	}
}
