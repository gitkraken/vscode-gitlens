import type { Remote } from '@eamodio/supertalk';
import * as l10n from '@vscode/l10n';
import type { ReactiveController, ReactiveControllerHost, TemplateResult } from 'lit';
import { css, html, nothing } from 'lit';
import { formatPlural } from '@gitlens/utils/plural.js';
import { isSubscriptionTrialOrPaidFromState } from '../../../../../plus/gk/utils/subscription.utils.js';
import type { GraphServices } from '../../../../plus/graph/graphService.js';
import type { PullConflictPreview } from '../../../../rpc/services/branches.js';
import type { AppState } from '../context.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import type { GitActionsInput } from './gitActions.utils.js';

// KEEP: wait a beat after a surface opens, so a passing hover preview spends no merge simulation
const settleDelay = 150;

export interface PullConflictPredictionSource {
	readonly services: Remote<GraphServices> | undefined;
	readonly state: AppState | undefined;
	readonly input: GitActionsInput;
	readonly branchName: string | undefined;
	readonly pull: boolean;
	readonly open: boolean;
}

function getPullConflictRequest(source: PullConflictPredictionSource): { repoPath: string; key: string } | undefined {
	const repoPath = getSelectedRepoPath(source.state ?? {});
	const branchState = source.input.branchState;
	if (repoPath == null || branchState == null || !source.pull) return undefined;

	const stats = source.input.wipState?.workDirStats;
	const fingerprint = stats != null ? `${stats.added}.${stats.modified}.${stats.deleted}.${stats.renamed ?? 0}` : '-';
	return {
		repoPath: repoPath,
		key: `${repoPath}|${source.branchName ?? ''}|${branchState.behind}|${branchState.ahead}|${branchState.upstreamSha ?? ''}|${fingerprint}`,
	};
}

function samePullConflictPreview(a: PullConflictPreview | undefined, b: PullConflictPreview | undefined): boolean {
	if (a === b) return true;
	if (a == null || b == null) return false;
	if (a.kind !== b.kind) return false;

	return (
		(a.kind === 'clean' || a.kind === 'unavailable' ? undefined : a.count) ===
		(b.kind === 'clean' || b.kind === 'unavailable' ? undefined : b.count)
	);
}

export class PullConflictPredictionController implements ReactiveController {
	private _key?: string;
	private _requestId = 0;
	private _settleTimer?: ReturnType<typeof setTimeout>;
	private _value?: PullConflictPreview;

	constructor(
		private readonly host: ReactiveControllerHost,
		private readonly getSource: () => PullConflictPredictionSource,
	) {
		host.addController(this);
	}

	get value(): PullConflictPreview | undefined {
		return this._value;
	}

	hostUpdate(): void {
		if (this._key == null || this._key === getPullConflictRequest(this.getSource())?.key) return;

		this._key = undefined;
		this._value = undefined;
		this._requestId++;
	}

	hostUpdated(): void {
		if (this.getSource().open) {
			this.armSettle();
		} else {
			this.cancelSettle();
		}
	}

	hostDisconnected(): void {
		this.cancelSettle();
	}

	private cancelSettle(): void {
		if (this._settleTimer != null) {
			clearTimeout(this._settleTimer);
			this._settleTimer = undefined;
		}
	}

	private armSettle(): void {
		// KEEP: never restart a running countdown; WIP pushes faster than the delay would starve the fetch
		if (this._settleTimer != null) return;

		this._settleTimer = setTimeout(() => {
			this._settleTimer = undefined;
			void this.ensureFetched();
		}, settleDelay);
	}

	private async ensureFetched(): Promise<void> {
		const source = this.getSource();
		if (!source.open) return;

		const request = getPullConflictRequest(source);
		if (request == null || this._key === request.key) return;

		const subState = source.state?.subscription?.state;
		if (subState != null && !isSubscriptionTrialOrPaidFromState(subState)) return;

		const services = source.services;
		if (services == null) return;

		this._key = request.key;
		const requestId = ++this._requestId;

		let result: PullConflictPreview | undefined;
		try {
			const branches = await services.branches;
			result = await branches.getPullConflictPreview(request.repoPath);
		} catch {
			result = undefined;
		}

		if (requestId !== this._requestId) return;

		if (result == null) {
			this._key = undefined;
		}

		if (samePullConflictPreview(this._value, result)) return;

		this._value = result;
		this.host.requestUpdate();
	}
}

export function renderPullConflictBanner(conflicts: PullConflictPreview | undefined): TemplateResult {
	let banner;
	if (conflicts != null && conflicts.kind !== 'clean' && conflicts.kind !== 'unavailable') {
		const blocked = conflicts.kind === 'dirty-overlap';

		banner = html`<p class="banner ${blocked ? 'banner--blocked' : 'banner--conflict'}">
			<code-icon icon=${blocked ? 'error' : 'warning'}></code-icon>${
				blocked
					? formatPlural(
							l10n.t(
								'{count, plural, one{Unable to pull — uncommitted changes in {count} file} other{Unable to pull — uncommitted changes in {count} files}}',
							),
							{ count: conflicts.count },
						)
					: formatPlural(
							l10n.t(
								'{count, plural, one{Pulling will cause conflicts in {count} file} other{Pulling will cause conflicts in {count} files}}',
							),
							{ count: conflicts.count },
						)
			}
		</p>`;
	}

	// KEEP: render the slot while empty, so the verdict arriving later can transition open instead of popping
	return html`<div class="banner-slot${banner != null ? ' is-open' : ''}">
		<div class="banner-slot__inner">${banner ?? nothing}</div>
	</div>`;
}

export const pullConflictBannerStyles = css`
	.banner-slot {
		display: grid;
		grid-template-rows: 0fr;
		transition: grid-template-rows 240ms ease;
	}

	.banner-slot.is-open {
		grid-template-rows: 1fr;
	}

	.banner-slot__inner {
		min-height: 0;
		overflow: hidden;
	}

	.banner-slot .banner {
		opacity: 0;
		transition: opacity 180ms ease 60ms;
	}

	.banner-slot.is-open .banner {
		opacity: 1;
	}

	@media (prefers-reduced-motion: reduce) {
		.banner-slot,
		.banner-slot .banner {
			transition: none;
		}
	}

	/* KEEP: inline flow, not flex; code-icon's vertical-align: text-bottom only applies in inline flow */
	.banner {
		--banner-fill: color-mix(in srgb, var(--banner-color) 82%, #000);

		margin: 0;
		font-weight: 500;
		color: oklab(from var(--banner-fill) clamp(0, (0.57 - l) * 1000, 1) 0 0);
		background-color: var(--banner-fill);
	}

	@supports (color: contrast-color(red)) {
		.banner {
			color: contrast-color(var(--banner-fill));
		}
	}

	.banner code-icon {
		margin-inline-end: var(--gl-space-4);
	}

	.banner--blocked {
		--banner-color: var(--gl-color-feedback-danger-quiet-fg);
	}

	.banner--conflict {
		--banner-color: var(--vscode-gitlens-decorations\\.statusMergingOrRebasingConflictForegroundColor);
	}
`;
