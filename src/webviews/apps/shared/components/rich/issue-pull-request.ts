import * as l10n from '@vscode/l10n';
import { css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { when } from 'lit/directives/when.js';
import { GlElement } from '@gitlens/components/components/element.js';
import { getAutolinkIcon } from '@gitlens/components/components/icons/providerIcons.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { PullRequestStackInfo } from '@gitlens/git/models/pullRequest.js';
import '../button.js';
import '@gitlens/components/components/codeIcon.js';
import '../formatted-date.js';

declare global {
	interface HTMLElementTagNameMap {
		'issue-pull-request': IssuePullRequest;
	}

	interface GlobalEventHandlersEventMap {
		'gl-issue-pull-request-details': CustomEvent<{ id: string; providerId: string | undefined }>;
	}
}

@customElement('issue-pull-request')
export class IssuePullRequest extends GlElement {
	static override styles = css`
		/* Matches the graph's ref-pill hover card (.gl-graph__ref-metadata-card) — same stack, gaps, type
		   sizes and muted tones, so a pull request reads identically wherever it's hovered. */
		:host {
			display: flex;
			flex-direction: column;
			gap: 0.4rem;
			font-size: var(--gl-font-base);
		}

		/* Flex, not the grid the full card uses: compact renders a single row, and the grid's icon spanned
		   rows 1/3 — so a second, empty row plus its row-gap padded the component below its own ink and the
		   text rode high inside the anchor's hover box. */
		:host([compact]) {
			display: flex;
			/* Explicit: the base host is a column, and inheriting that stacked the icon above the title. */
			flex-direction: row;
			gap: 0.6rem;
			align-items: center;
		}

		/* Icon, title, identifier and the actions share the first line; the actions sit hard right, past
		   the identifier. Baseline alignment keeps a wrapped title level with the id that follows it. */
		/* Never wraps: the actions have to stay on the first line, at its right edge. Only the title/id box
		   inside it wraps, so a long title grows downward without pushing the actions onto a row of their own. */
		.head {
			display: flex;
			flex-wrap: nowrap;
			gap: 0.2rem 0.5rem;
			/* Centered, not flex-start: the actions button is taller than the text, so top-aligning left the
			   icon, title and id riding above it. */
			align-items: center;
		}

		.head-text {
			display: flex;
			flex: 1 1 auto;
			flex-wrap: wrap;
			gap: 0.2rem 0.5rem;
			align-items: baseline;
			min-width: 0;
		}

		/* Inherits rather than taking the link colour: the ref card's title is plain, and two differently
		   coloured titles was the most visible mismatch between the two cards. Still underlines on hover,
		   so the affordance survives. */
		a {
			color: inherit;
			text-decoration: none;
		}

		a:hover {
			text-decoration: underline;
		}

		.icon {
			flex-shrink: 0;
			align-self: center;
			text-align: center;
		}

		.icon--pr-opened {
			color: var(--vscode-gitlens-openPullRequestIconColor);
		}

		.icon--pr-closed {
			color: var(--vscode-gitlens-closedPullRequestIconColor);
		}

		.icon--pr-merged {
			color: var(--vscode-gitlens-mergedPullRequestIconColor);
		}

		.icon--pr-queued {
			color: var(--vscode-gitlens-queuedPullRequestIconColor);
		}

		.icon--pr-draft {
			color: var(--vscode-descriptionForeground);
		}

		.icon--issue-opened {
			color: var(--vscode-gitlens-openAutolinkedIssueIconColor);
		}

		.icon--issue-closed {
			color: var(--vscode-gitlens-closedAutolinkedIssueIconColor);
		}

		.title {
			flex: 1 1 60%;
			min-width: 0;
			margin: 0;
			font-weight: var(--gl-font-weight-semibold);
			overflow-wrap: break-word;
		}

		/* Compact pill: the count is a flex sibling of the identifier so both are centered against the same
		   box. As an inline box it relied on vertical-align, which centers on an approximated x-height —
		   close enough to look like a mistake rather than a choice. */
		:host([compact]) .title {
			display: flex;
			gap: 0.4rem;
			align-items: center;
			font-weight: inherit;
		}

		.date {
			margin: 0;
			font-size: 1.1rem;
			color: var(--vscode-descriptionForeground);
		}

		.identifier {
			flex: none;
			font-variant-numeric: tabular-nums;
			color: var(--vscode-descriptionForeground);
		}

		/* Pushed to the head's right edge — past the identifier — rather than occupying a column of its own. */
		.details {
			display: flex;
			flex: none;
			gap: var(--gl-space-2);
			align-items: center;
			margin: 0;
		}

		.badge {
			display: inline-block;
			padding: 0.1rem 0.4rem;
			font-size: 0.9em;
			line-height: 1;
			border: var(--gl-border-width) solid var(--vscode-descriptionForeground);
			border-radius: var(--gl-radius-sm);
			opacity: 0.8;
		}

		/* Its own row in the content column, below the metadata line — inline it competed with the
		   author/state/date for a line that's already dense. */
		.stack-line {
			display: flex;
			gap: 0.4rem;
			align-items: center;
			margin: 0;
			font-size: 1.1rem;
			color: var(--vscode-descriptionForeground);
		}

		/* The layer count, in the same wash-box treatment the graph's ref-pill chip uses. Sits directly
		   against the identifier before it — no separator, so icon/number/count read as one unit. */
		.stack {
			display: inline-flex;
			gap: 0.2rem;
			align-items: center;
			height: 1.5rem;
			padding: 0 0.3rem;
			/* Pushed to the line's trailing edge, under the actions in the head above it. */
			margin-inline-start: auto;
			font-size: var(--gl-font-micro);
			font-variant-numeric: tabular-nums;
			/* Without both of these the box inherits the paragraph's line-height and grows to the full line
			   box — tall, and sitting on the text baseline rather than centered against it. */
			line-height: 1;
			vertical-align: middle;
			background: color-mix(in srgb, currentColor 18%, transparent);
			border-radius: 0.3rem;
			--code-icon-size: 1.1rem;
		}

		/* The layers glyph reads ~1px high against the count under flex centering; nudge it level. */
		.stack code-icon {
			transform: translateY(0.1rem);
		}

		.queue {
			display: flex;
			gap: 0.3rem;
			align-items: center;
			margin: 0;
			font-size: 1.1rem;
			color: var(--vscode-gitlens-queuedPullRequestIconColor);
		}

		.review {
			display: flex;
			gap: 0.3rem;
			align-items: center;
			margin: 0;
			font-size: 1.1rem;
		}

		.review--approved {
			color: var(--vscode-gitlens-mergedPullRequestIconColor);
		}

		.review--changes-requested {
			color: var(--vscode-gitlens-closedPullRequestIconColor);
		}

		.review--review-required {
			opacity: 0.8;
		}
	`;

	@property()
	url = '';

	@property()
	name = '';

	@property()
	date?: number | string | Date;

	@property()
	dateFormat?: string;

	@property()
	dateStyle?: string;

	/** `queued` is an open pull request waiting in a merge queue — pair it with {@link queueStatus}. */
	@property()
	status: 'opened' | 'closed' | 'merged' | 'queued' | undefined = 'merged';

	/** Where a `queued` pull request stands in its merge queue, as its own line under the metadata. */
	@property({ attribute: false })
	queueStatus?: string;

	@property()
	type: 'autolink' | 'issue' | 'pr' = 'autolink';

	@property()
	identifier = '';

	/** Numeric id of the PR/issue (no `#` prefix). Carried on the `gl-issue-pull-request-details`
	 *  event so listeners can route by chip when multiple chips share a panel. */
	@property({ attribute: 'item-id' })
	itemId?: string;

	/** Provider id (e.g. 'github') — carried on the `gl-issue-pull-request-details` event so the
	 *  host can resolve the PR by id via the matching integration. */
	@property({ attribute: 'provider-id' })
	providerId?: string;

	@property({ type: Boolean, reflect: true })
	compact?: boolean;

	@property()
	author?: string;

	@property({ type: Boolean })
	isDraft?: boolean;

	/**
	 * What {@link date} actually is — "updated", "merged", and so on.
	 *
	 * Without it the date sits directly after the state and reads as belonging to it: a caller passing an
	 * `updatedDate` for an open pull request rendered "opened 2 hours ago", naming the wrong event. Callers
	 * that pass a created/closed date matching the state leave this unset and read correctly as before.
	 */
	@property({ attribute: 'date-label' })
	dateLabel?: 'updated' | 'opened' | 'closed' | 'merged';

	/** Stack membership, when this pull request is one layer of a stack. */
	@property({ attribute: false })
	stack?: Pick<PullRequestStackInfo, 'number' | 'position' | 'size'>;

	@property()
	reviewDecision?: string;

	@property({ type: Boolean })
	details = false;

	/** Suppresses the "Open Details" eye even when {@link details} is set — for callers whose chip
	 *  body already opens the same details view on click, so the card doesn't offer it twice. */
	@property({ type: Boolean, attribute: 'hide-details-action' })
	hideDetailsAction = false;

	@property({ type: Boolean })
	openOnRemote = false;

	private renderDate() {
		if (!this.date) return nothing;

		return html`<formatted-date
			.date=${new Date(this.date)}
			.format=${this.dateFormat}
			.dateStyle=${this.dateStyle}
		></formatted-date>`;
	}

	override render(): unknown {
		const { icon, modifier } = getAutolinkIcon(this.type, this.status, this.isDraft);

		if (this.compact) {
			return html`
				<span class="icon icon--${modifier}"
					><code-icon
						icon=${icon}
						aria-label=${
							// Queued shares the open glyph, so the label — not just the tint — has to say so.
							this.status === 'queued' ? (this.queueStatus ?? l10n.t('Queued to merge')) : nothing
						}
					></code-icon
				></span>
				<p class="title">
					${this.identifier}${
						this.stack != null
							? html`<span
									class="stack"
									title=${l10n.t('Layer {position} of {size}', { position: this.stack.position, size: this.stack.size })}
									><code-icon icon="layers" aria-hidden="true"></code-icon
									>${this.stack.position}/${this.stack.size}</span
								>`
							: nothing
					}
				</p>
			`;
		}

		return html`
			<div class="head">
				<span class="icon icon--${modifier}"><code-icon icon=${icon}></code-icon></span>
				<div class="head-text">
					<p class="title" dir="auto">
						<a href="${this.url}">${this.name}</a>
					</p>
					${
						// The identifier trails the title rather than leading the metadata line — same shape as
						// the graph's ref-pill card, so a pull request reads identically wherever it's hovered.
						this.identifier ? html`<span class="identifier">${this.identifier}</span>` : nothing
					}
				</div>
				${when(
					(this.details === true && !this.hideDetailsAction) || this.openOnRemote === true,
					() => html`
						<p class="details">
							${
								this.details && !this.hideDetailsAction
									? html`<gl-button
											appearance="toolbar"
											tooltip=${l10n.t('Open Details')}
											@click=${() => this.onDetailsClicked()}
											><code-icon icon="eye"></code-icon
										></gl-button>`
									: nothing
							}
							${
								this.openOnRemote && this.url
									? html`<gl-button
											appearance="toolbar"
											tooltip=${l10n.t('Open on Remote')}
											href=${this.url}
											><code-icon icon="globe"></code-icon
										></gl-button>`
									: nothing
							}
						</p>
					`,
				)}
			</div>
			<p class="date">
				${
					// "Opened by" holds whatever became of it since, and matches the graph's ref-pill card.
					this.author
						? localizedContent(l10n.t('Opened by {author}'), {
								author: html`<span dir="auto">${this.author}</span>`,
							})
						: nothing
				}${this.isDraft ? html` <span class="badge">${l10n.t('Draft')}</span>` : nothing}${
					// With a `dateLabel` the state word is redundant — the coloured icon already carries state,
					// and the label names the date. Without one the state IS the date's label ("opened 3 days
					// ago" over a created date), so it has to stay.
					this.dateLabel
						? html`${this.author ? ' · ' : nothing}${this.renderDateWithLabel(this.dateLabel)}`
						: html` ${this.renderDateWithLabel(this.status)}`
				}
			</p>
			${
				this.stack != null
					? html`<p class="stack-line">
							<code-icon icon="layers"></code-icon>${l10n.t('Stack #{0}', this.stack.number)}<span
								class="stack"
								>${this.stack.position}/${this.stack.size}</span
							>
						</p>`
					: nothing
			}
			${
				this.status === 'queued'
					? html`<p class="queue">
							<code-icon icon="history"></code-icon> ${this.queueStatus ?? l10n.t('Queued to merge')}
						</p>`
					: nothing
			}
			${this.renderReviewDecision()}
		`;
	}

	private renderDateWithLabel(label: string | undefined) {
		const date = this.renderDate();
		switch (label) {
			case 'updated':
				return localizedContent(l10n.t('updated {date}'), { date: date });
			case 'opened':
				return localizedContent(l10n.t('opened {date}'), { date: date });
			case 'closed':
				return localizedContent(l10n.t('closed {date}'), { date: date });
			case 'merged':
				return localizedContent(l10n.t('merged {date}'), { date: date });
			default:
				return date;
		}
	}

	private renderReviewDecision() {
		if (!this.reviewDecision || this.type !== 'pr') return nothing;

		let label: string;
		let icon: string;
		let cls: string;
		switch (this.reviewDecision) {
			case 'Approved':
				label = l10n.t('Approved');
				icon = 'pass';
				cls = 'review--approved';
				break;
			case 'ChangesRequested':
				label = l10n.t('Changes Requested');
				icon = 'request-changes';
				cls = 'review--changes-requested';
				break;
			case 'ReviewRequired':
				label = l10n.t('Review Required');
				icon = 'comment-unresolved';
				cls = 'review--review-required';
				break;
			default:
				return nothing;
		}

		return html`<p class="review ${cls}"><code-icon icon=${icon}></code-icon> ${label}</p>`;
	}

	private onDetailsClicked() {
		this.emit('gl-issue-pull-request-details', {
			id: this.itemId ?? '',
			providerId: this.providerId,
		});
	}
}
