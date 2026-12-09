import { SignalWatcher } from '@lit-labs/signals';
import { consume } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { css, html, LitElement, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { srOnly } from '@gitlens/components/components/styles/lit/a11y.css.js';
import { scrollableBase } from '@gitlens/components/components/styles/lit/base.css.js';
import type {
	BranchCleanupDeleteItem,
	BranchCleanupDeleteReason,
	BranchCleanupDeleteResult,
	BranchCleanupReason,
	BranchCleanupRemoteDeleteReason,
	BranchCleanupScan,
	BranchCleanupScanItem,
} from '@gitlens/git/utils/branchCleanup.utils.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { Unsubscribe } from '../../../../rpc/services/types.js';
import { noop } from '../../../shared/actions/rpc.js';
import type { Checkbox } from '../../../shared/components/checkbox/checkbox.js';
import type { GlSegmentedControl } from '../../../shared/components/segmented/segmented.js';
import type { Resource } from '../../../shared/state/resource.js';
import { createResource } from '../../../shared/state/resource.js';
import { graphServicesContext, graphStateContext } from '../context.js';
import { getSelectedRepoPath } from '../utils/repository.utils.js';
import type { BranchCleanupFilter, BranchCleanupPlan, BranchCleanupSelection } from './branchCleanupWizard.utils.js';
import {
	buildBranchCleanupPlan,
	countBranchCleanupItems,
	countBranchCleanupRemoteBranches,
	createBranchCleanupDeleteRequest,
	filterBranchCleanupItems,
	getBranchCleanupAnnouncedProgress,
	getBranchCleanupDeleteProgress,
	getBranchCleanupItemKey,
	getBranchCleanupPlanDeleteCount,
	getBranchCleanupSelectAllState,
	getDefaultBranchCleanupSelection,
	getSelectedBranchCleanupItems,
	groupBranchCleanupDeleteResult,
	hasBranchCleanupDeleteLeftovers,
	hasBranchCleanupWorktreeFolder,
	isBranchCleanupDeleteResultRecent,
	isSameBranchCleanupPlan,
	reconcileBranchCleanupSelection,
	setBranchCleanupItemSelected,
	setBranchCleanupVisibleSelected,
} from './branchCleanupWizard.utils.js';
import '../../../shared/components/button.js';
import '../../../shared/components/checkbox/checkbox.js';
import '../../../shared/components/formatted-date.js';
import '../../../shared/components/segmented/segmented.js';
import '@gitlens/components/components/codeIcon.js';

type BranchCleanupStep = 'review' | 'confirm' | 'progress' | 'result';

const collapsedDeletedLimit = 10;

function renderRefName(name: string, keepTail?: boolean) {
	const segments = name.split('/');
	const last = segments.pop()!;
	return html`${segments.map(segment => html`${segment}/<wbr />`)}${keepTail ? html`<span class="nowrap">${last}</span>` : last}`;
}

let dismissedDeleteRun: { repoPath: string; startedAt: number } | undefined;
let activeDelete: { repoPath: string; controller: AbortController; owner: GlGraphBranchCleanup } | undefined;

function isDismissedDeleteRun(result: BranchCleanupDeleteResult): boolean {
	return dismissedDeleteRun?.repoPath === result.repoPath && dismissedDeleteRun.startedAt === result.startedAt;
}

export function getBranchCleanupReasonLabel(reason: BranchCleanupReason, mergedInto: string | undefined): string {
	switch (reason) {
		case 'current':
			return l10n.t('Currently checked out');
		case 'default':
			return l10n.t('Default branch');
		case 'protected':
			return l10n.t('Protected branch');
		case 'worktreeOpened':
			return l10n.t('Worktree is open in this window');
		case 'worktreeDefault':
			return l10n.t('Checked out in the main worktree');
		case 'worktreeAgentActive':
			return l10n.t('An agent is active in its worktree');
		case 'worktreeHasChanges':
			return l10n.t('Worktree has uncommitted changes');
		case 'worktreeChangesUnknown':
			return l10n.t("Worktree changes couldn't be checked");
		case 'worktreeLocked':
			return l10n.t('Worktree is locked');
		case 'worktreeDetachedUnreachable':
			return l10n.t('Detached commit not found on any branch or tag');
		case 'upstreamGoneWithOwnCommits':
			return l10n.t('Upstream is gone, but it has unmerged commits');
		case 'possiblySquashMerged':
			return mergedInto != null
				? l10n.t('Possibly squash merged into {0}', mergedInto)
				: l10n.t('Possibly squash merged');
		case 'stale':
			return l10n.t('No recent commits');
		case 'merged':
			return mergedInto != null ? l10n.t('Merged into {0}', mergedInto) : l10n.t('Merged');
		case 'rebaseMerged':
			return mergedInto != null ? l10n.t('Rebase merged into {0}', mergedInto) : l10n.t('Rebase merged');
		case 'upstreamGoneNoOwnCommits':
			return l10n.t('Upstream is gone and it has no commits of its own');
		case 'worktreePrunable':
			return l10n.t('Worktree folder is missing');
	}
}

export function getBranchCleanupDeleteReasonLabel(reason: BranchCleanupDeleteReason): string {
	switch (reason) {
		case 'notScanned':
			return l10n.t('Not part of the latest check');
		case 'cancelled':
			return l10n.t('Cancelled');
		case 'changed':
			return l10n.t('Changed since the check');
		case 'current':
			return l10n.t('Now checked out');
		case 'default':
			return l10n.t('Now the default branch');
		case 'protected':
			return l10n.t('Now a protected branch');
		case 'checkedOut':
			return l10n.t('Now checked out in a worktree');
		case 'worktreeChanged':
			return l10n.t('Its worktree now has changes or a different branch');
		case 'worktreeOpened':
			return l10n.t('Its worktree is now open in this window');
		case 'worktreeDefault':
			return l10n.t('Its worktree is now the main worktree');
		case 'worktreeLocked':
			return l10n.t('Its worktree is locked — unlock it, then try again');
		case 'worktreeFolderPresent':
			return l10n.t(
				"A folder at its worktree's path isn't a valid worktree — run {0} to remove the record",
				'git worktree prune',
			);
		case 'agentAttached':
			return l10n.t('An agent is now active in its worktree');
		case 'error':
			return l10n.t('Failed');
	}
}

export function getBranchCleanupRemoteDeleteReasonLabel(reason: BranchCleanupRemoteDeleteReason): string {
	switch (reason) {
		case 'remoteChanged':
			return l10n.t('The remote branch changed since it was last fetched');
		case 'remoteAhead':
			return l10n.t('The remote branch has commits that the local branch does not');
		case 'remoteUnverified':
			return l10n.t("The remote branch couldn't be verified");
		case 'error':
			return l10n.t('Failed');
	}
}

@customElement('gl-graph-branch-cleanup')
export class GlGraphBranchCleanup extends SignalWatcher(LitElement) {
	private static readonly componentStyles = css`
		:host {
			display: flex;
			flex-direction: column;
			min-height: 0;
		}

		.toolbar,
		.filters,
		.footer {
			display: flex;
			flex: none;
			flex-wrap: wrap;
			gap: var(--gl-space-8);
			align-items: center;
			padding: var(--gl-space-8) var(--gl-space-16);
		}

		.toolbar__status {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			min-width: 0;
			margin: 0;
			color: var(--vscode-descriptionForeground);
		}

		.toolbar__refresh {
			margin-inline-start: auto;
		}

		.filters {
			padding-top: 0;
		}

		.search {
			box-sizing: border-box;
			flex: 1 1 16rem;
			min-width: 0;
			max-width: 32rem;
			height: 2.4rem;
			padding: 0 var(--gl-space-6);
			font-family: var(--vscode-font-family);
			font-size: var(--vscode-font-size);
			color: var(--vscode-input-foreground);
			outline: none;
			background-color: var(--vscode-input-background);
			border: var(--gl-border-width) solid var(--vscode-input-border, transparent);
			border-radius: var(--gl-input-border-radius);
		}

		.search:focus {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: -1px;
		}

		.search::placeholder {
			color: var(--vscode-input-placeholderForeground);
		}

		.body {
			flex: 1 1 auto;
			min-height: 0;
			padding: 0 var(--gl-space-16) var(--gl-space-16);
			overflow: auto;
		}

		.footer {
			border-top: var(--gl-border-width) solid var(--gl-color-divider-base);
		}

		.footer__count {
			margin-inline-start: auto;
			color: var(--vscode-descriptionForeground);
		}

		.footer gl-checkbox {
			min-width: 0;
		}

		.footer gl-checkbox::part(label) {
			white-space: normal;
		}

		.notice {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			padding: var(--gl-space-4) var(--gl-space-8);
			margin: 0 var(--gl-space-16) var(--gl-space-8);
			border: var(--gl-border-width) solid var(--gl-color-feedback-warning-quiet-border);
			border-radius: var(--gl-radius-sm);
		}

		.notice[hidden] {
			display: none;
		}

		.notice > code-icon {
			flex: none;
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.notice__text {
			flex: 1 1 auto;
			min-width: 0;
		}

		gl-checkbox {
			--checkbox-spacing: var(--gl-space-6);

			margin-block: 0;
		}

		.check {
			--checkbox-spacing: 0;
		}

		table {
			width: 100%;
			border-collapse: collapse;
		}

		th,
		td {
			padding: var(--gl-space-4) var(--gl-space-8);
			vertical-align: top;
			text-align: start;
			border-bottom: var(--gl-border-width) solid var(--gl-color-divider-base);
		}

		thead th {
			position: sticky;
			top: 0;
			z-index: var(--gl-z-raised);
			font-weight: var(--gl-font-weight-semibold);
			color: var(--vscode-descriptionForeground);
			white-space: nowrap;
			background-color: var(--gl-color-surface-base);
			border-bottom: none;
			box-shadow: inset 0 calc(-1 * var(--gl-border-width)) 0 var(--gl-color-divider-base);
		}

		.select {
			width: 1px;
			padding-inline-end: 0;
		}

		.name {
			display: flex;
			gap: var(--gl-space-4);
			align-items: center;
			min-width: 12rem;
			overflow-wrap: break-word;
		}

		tr[data-changed] > .row-header {
			box-shadow: inset 0.2rem 0 0 var(--gl-color-feedback-warning-quiet-fg);
		}

		.sublabel {
			display: flex;
			gap: var(--gl-space-4);
			align-items: center;
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
			overflow-wrap: anywhere;
		}

		.kind {
			white-space: nowrap;
		}

		.kind[data-kind='safe'] code-icon {
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		.kind[data-kind='review'] code-icon,
		.sublabel[data-tone='warning'] code-icon {
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.reasons {
			padding: 0;
			margin: 0;
			list-style: none;
		}

		.date,
		.muted,
		.empty {
			color: var(--vscode-descriptionForeground);
		}

		.date {
			white-space: nowrap;
		}

		.name-text,
		.upstream {
			overflow-wrap: break-word;
		}

		.name-text {
			min-width: 0;
		}

		.upstream {
			min-width: 16rem;
		}

		.nowrap {
			white-space: nowrap;
		}

		.step-title {
			padding: 0;
			margin: 0 0 var(--gl-space-12);
			font: inherit;
			font-size: var(--gl-font-lg);
			font-weight: var(--gl-font-weight-semibold);
		}

		.group {
			max-width: 64rem;
			padding: var(--gl-space-8) var(--gl-space-12);
			margin-block-end: var(--gl-space-12);
			border: var(--gl-border-width) solid var(--gl-color-border-raised);
			border-radius: var(--gl-radius-sm);
		}

		.group[data-tone='warning'] {
			border-color: var(--gl-color-feedback-warning-quiet-border);
		}

		.group__title {
			display: flex;
			gap: var(--gl-space-8);
			align-items: center;
			padding: 0;
			margin: 0;
			font: inherit;
			font-weight: var(--gl-font-weight-semibold);
		}

		.group[data-tone='warning'] .group__title code-icon {
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.group[data-tone='ok'] .group__title code-icon {
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		.group__description {
			margin: var(--gl-space-4) 0 0;
			color: var(--vscode-descriptionForeground);
		}

		.group__items {
			padding: 0;
			margin: var(--gl-space-8) 0 0;
			list-style: none;
		}

		.plan-item {
			display: flex;
			gap: var(--gl-space-8);
			align-items: flex-start;
			padding-block: var(--gl-space-2);
		}

		.plan-item > code-icon {
			flex: none;
			margin-block-start: var(--gl-space-2);
		}

		.plan-item__text {
			display: flex;
			flex: 1 1 auto;
			flex-direction: column;
			min-width: 0;
			overflow-wrap: anywhere;
		}

		.plan-item__detail {
			font-size: var(--gl-font-sm);
			color: var(--vscode-descriptionForeground);
		}

		.status-ok {
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		.status-warning {
			color: var(--gl-color-feedback-warning-quiet-fg);
		}

		.status-error {
			color: var(--gl-color-feedback-danger-quiet-fg);
		}

		.progress__status,
		.result__summary {
			margin: 0 0 var(--gl-space-8);
		}

		.progress__bar {
			box-sizing: border-box;
			width: 100%;
			max-width: 64rem;
			margin: 0 0 var(--gl-space-12);
			accent-color: var(--vscode-progressBar-background);
		}

		.group__summary {
			font-weight: var(--gl-font-weight-semibold);
			cursor: pointer;
		}

		.group__summary code-icon {
			vertical-align: text-bottom;
			color: var(--gl-color-feedback-success-quiet-fg);
		}

		.group__summary:focus-visible {
			outline: var(--gl-border-width) solid var(--gl-color-border-focus);
			outline-offset: 2px;
		}

		@media (height <= 640px) {
			:host {
				overflow: hidden auto;
			}

			.body {
				flex: none;
				overflow: visible;
			}
		}
	`;
	static override styles = [scrollableBase, srOnly, GlGraphBranchCleanup.componentStyles];

	@consume({ context: graphStateContext, subscribe: false })
	private graphState!: typeof graphStateContext.__context__;

	@consume({ context: graphServicesContext, subscribe: true })
	private services?: typeof graphServicesContext.__context__;

	@state()
	private _step: BranchCleanupStep = 'review';

	@state()
	private _filter: BranchCleanupFilter = 'all';

	@state()
	private _query = '';

	@state()
	private _selected: BranchCleanupSelection = new Map();

	@state()
	private _changed: ReadonlySet<string> = new Set();

	@state()
	private _planChanged = false;
	private _missing = 0;
	private _ignoreMissing = false;

	@state()
	private _repoChangedWhileConfirming = false;

	@state()
	private _deleteRemotes = false;

	@state()
	private _deleteResult: BranchCleanupDeleteResult | undefined;

	@state()
	private _deleteFailed = false;

	@state()
	private _cancelling = false;

	private readonly _scan: Resource<BranchCleanupScan | undefined, [string]> = createResource(
		async (signal, repoPath) => {
			const cleanup = await this.services?.branchCleanup;
			if (cleanup == null) return undefined;

			const scan = await cleanup.scan(repoPath, signal);
			if (!signal.aborted && scan != null) {
				this.graphState.branchCleanupSummary = { repoPath: repoPath, status: 'loaded', summary: scan.summary };
			}
			return scan;
		},
	);

	private _repoPath: string | undefined;
	private _reconciledScan: BranchCleanupScan | undefined;
	private _pendingFocus: BranchCleanupStep | undefined;
	private _subscribedServices: typeof graphServicesContext.__context__;
	private _unsubscribes: Unsubscribe[] = [];

	private get repoPath(): string | undefined {
		return getSelectedRepoPath(this.graphState);
	}

	private get loadedScan(): BranchCleanupScan | undefined {
		const scan = this._scan.value.get();
		return scan?.repoPath === this.repoPath ? scan : undefined;
	}

	override disconnectedCallback(): void {
		this.releaseSubscription();
		this._subscribedServices = undefined;
		this._repoPath = undefined;
		this._reconciledScan = undefined;
		this._scan.reset();
		this._deleteResult = undefined;
		this._deleteFailed = false;
		this._cancelling = false;
		this._step = 'review';
		this._changed = new Set();
		this._planChanged = false;
		this._missing = 0;
		this._ignoreMissing = false;
		this._repoChangedWhileConfirming = false;
		super.disconnectedCallback?.();
	}

	protected override willUpdate(): void {
		this.reconcileSelection();

		const services = this.services;
		if (services == null) return;

		if (services !== this._subscribedServices) {
			this._subscribedServices = services;
			void this.subscribe(services).catch(noop);
		}

		const repoPath = this.repoPath;
		if (repoPath != null && repoPath !== this._repoPath) {
			this._repoPath = repoPath;
			if (this._deleteResult != null && this._deleteResult.repoPath !== repoPath) {
				this._deleteResult = undefined;
			}
			if (this._step === 'progress' || this._step === 'result') {
				this._step = 'review';
			}
			this.fetchScan(repoPath);
			void this.restoreDeleteResult(services, repoPath).catch(noop);
		}
	}

	protected override updated(): void {
		const step = this._pendingFocus;
		if (step == null) return;

		this._pendingFocus = undefined;
		if (step !== 'review') {
			this.renderRoot.querySelector<HTMLElement>('.step-title')?.focus();
			return;
		}

		const target =
			this.renderRoot.querySelector<HTMLElement>('.continue:not([disabled])') ??
			this.renderRoot.querySelector<HTMLElement>('.search');
		target?.focus();
	}

	private reconcileSelection(): void {
		const scan = this.loadedScan;
		if (scan != null && scan !== this._reconciledScan) {
			if (scan.repoPath !== this._reconciledScan?.repoPath) {
				this._selected = getDefaultBranchCleanupSelection(scan.items);
				this.clearChangeNotice();
				if (this._step === 'confirm') {
					this._step = 'review';
				}
			} else {
				const previousPlan = this._step === 'confirm' ? this.getPlan(this._reconciledScan) : undefined;
				const { selected, changed, missing } = reconcileBranchCleanupSelection(this._selected, scan.items);
				this._selected = selected;
				if (this._ignoreMissing) {
					this._ignoreMissing = false;
				} else {
					this._missing += missing;
				}
				if (changed.size) {
					this._changed = new Set([...this._changed, ...changed]);
				}
				if (previousPlan != null && !isSameBranchCleanupPlan(previousPlan, this.getPlan(scan))) {
					this._planChanged = true;
					this.goToStep('review', this.matches(':focus-within'));
				}
			}
			this._reconciledScan = scan;
		}

		if (this._step === 'confirm' && !this.getSelectedItems(scan).length) {
			this.goToStep('review', this.matches(':focus-within'));
		}
	}

	private releaseSubscription(): void {
		const unsubscribes = this._unsubscribes;
		this._unsubscribes = [];
		for (const unsubscribe of unsubscribes) {
			void Promise.resolve(unsubscribe).then(fn => fn());
		}
	}

	private async subscribe(services: NonNullable<typeof graphServicesContext.__context__>): Promise<void> {
		const cleanup = await services.branchCleanup;
		if (services !== this._subscribedServices || !this.isConnected) return;

		this.releaseSubscription();
		this._unsubscribes = [
			cleanup.onChanged(e => {
				if (e.repoPath !== this._repoPath || this._step === 'progress' || this._step === 'result') return;

				if (this._step === 'confirm') {
					this._repoChangedWhileConfirming = true;
					return;
				}

				this.fetchScan(e.repoPath);
			}),
			cleanup.onDeleteProgress(e => this.onDeleteProgress(e)),
		];
	}

	private async restoreDeleteResult(
		services: NonNullable<typeof graphServicesContext.__context__>,
		repoPath: string,
	): Promise<void> {
		const cleanup = await services.branchCleanup;
		const result = await cleanup.getLastDeleteResult(repoPath);
		if (result == null || repoPath !== this._repoPath || this._step === 'progress' || this._step === 'result') {
			return;
		}
		if (isDismissedDeleteRun(result) || !isBranchCleanupDeleteResultRecent(result, Date.now())) return;

		this._deleteResult = result;
		this._deleteFailed = false;
		this.goToStep(result.completedAt == null ? 'progress' : 'result', this.matches(':focus-within'));
	}

	private onDeleteProgress(e: BranchCleanupDeleteResult): void {
		if (e.repoPath !== this._repoPath || this._step !== 'progress') return;

		const current = this._deleteResult;
		if (current != null ? current.startedAt !== e.startedAt : e.completedAt != null) return;

		this._deleteResult = e;
		if (e.completedAt != null && activeDelete?.owner !== this) {
			this.goToStep('result', this.matches(':focus-within'));
		}
	}

	private async runDelete(scan: BranchCleanupScan, plan: BranchCleanupPlan): Promise<void> {
		const services = this.services;
		if (services == null || activeDelete != null) return;

		const repoPath = scan.repoPath;
		const controller = new AbortController();
		activeDelete = { repoPath: repoPath, controller: controller, owner: this };
		this._deleteResult = undefined;
		this._deleteFailed = false;
		this._cancelling = false;
		this.goToStep('progress', true);

		let result: BranchCleanupDeleteResult | undefined;
		try {
			const cleanup = await services.branchCleanup;
			result = await cleanup.delete(
				repoPath,
				createBranchCleanupDeleteRequest(scan, plan, this._selected, { deleteRemotes: this._deleteRemotes }),
				controller.signal,
			);
		} catch {
			result = undefined;
		} finally {
			if (activeDelete?.controller === controller) {
				activeDelete = undefined;
			}
			this._cancelling = false;
		}

		if (repoPath !== this._repoPath || this._step !== 'progress') return;

		if (result != null) {
			this._deleteResult = result;
		} else {
			this._deleteFailed = true;
		}
		this.goToStep('result', this.matches(':focus-within'));
	}

	private getSelectedItems(scan: BranchCleanupScan | undefined): BranchCleanupScanItem[] {
		return scan != null ? getSelectedBranchCleanupItems(scan.items, this._selected) : [];
	}

	private getPlan(scan: BranchCleanupScan | undefined): BranchCleanupPlan {
		return buildBranchCleanupPlan(this.getSelectedItems(scan), { deleteRemotes: this._deleteRemotes });
	}

	private fetchScan(repoPath: string): void {
		this._repoChangedWhileConfirming = false;
		void this._scan.fetch(repoPath);
	}

	private clearChangeNotice(): void {
		if (this._changed.size) {
			this._changed = new Set();
		}
		this._planChanged = false;
		this._missing = 0;
		this._ignoreMissing = false;
	}

	private goToStep(step: BranchCleanupStep, focus: boolean): void {
		this._step = step;
		if (focus) {
			this._pendingFocus = step;
		}
	}

	private readonly onRefresh = (): void => {
		const repoPath = this.repoPath;
		if (repoPath == null) return;

		this._repoPath = repoPath;
		this.fetchScan(repoPath);
	};

	private readonly onFilterChange = (e: Event): void => {
		const value = (e.target as GlSegmentedControl).value;
		if (value === 'safe' || value === 'review' || value === 'all') {
			this._filter = value;
		}
	};

	private readonly onQueryInput = (e: InputEvent): void => {
		this._query = (e.target as HTMLInputElement).value;
	};

	private readonly onItemSelectedChange = (e: Event): void => {
		const checkbox = e.target as Checkbox;
		const item = this.loadedScan?.items.find(i => getBranchCleanupItemKey(i) === checkbox.value);
		if (item == null) return;

		this._selected = setBranchCleanupItemSelected(this._selected, item, checkbox.checked);
		this.clearChangeNotice();
	};

	private readonly onVisibleSelectedChange = (e: Event): void => {
		const scan = this.loadedScan;
		if (scan == null) return;

		this._selected = setBranchCleanupVisibleSelected(
			filterBranchCleanupItems(scan.items, this._filter, this._query),
			this._selected,
			(e.target as Checkbox).checked,
		);
		this.clearChangeNotice();
	};

	private readonly onDeleteRemotesChange = (e: Event): void => {
		this._deleteRemotes = (e.target as Checkbox).checked;
	};

	private readonly onContinue = (): void => {
		if (!this.getSelectedItems(this.loadedScan).length) return;

		this.clearChangeNotice();
		this.goToStep('confirm', true);
	};

	private readonly onBack = (): void => {
		this.goToStep('review', true);

		const repoPath = this._repoPath;
		if (this._repoChangedWhileConfirming && repoPath != null) {
			this.fetchScan(repoPath);
		}
	};

	private readonly onDismissNotice = (): void => {
		this.clearChangeNotice();
	};

	private readonly onRemoveFromPlan = (e: Event): void => {
		const key = (e.currentTarget as HTMLElement).dataset.key;
		const item = key != null ? this._selected.get(key) : undefined;
		if (item == null) return;

		this._selected = setBranchCleanupItemSelected(this._selected, item, false);
		this._pendingFocus = 'confirm';
	};

	private readonly onDelete = (): void => {
		const scan = this.loadedScan;
		if (scan == null || scan !== this._reconciledScan) return;

		const plan = this.getPlan(scan);
		if (!getBranchCleanupPlanDeleteCount(plan)) return;

		void this.runDelete(scan, plan);
	};

	private readonly onCancel = (): void => {
		const active = activeDelete;
		if (active == null || active.repoPath !== this._repoPath) return;

		active.controller.abort();
		this._cancelling = true;
	};

	private readonly onDone = (): void => {
		const result = this._deleteResult;
		if (result != null) {
			dismissedDeleteRun = { repoPath: result.repoPath, startedAt: result.startedAt };
		}

		this._deleteResult = undefined;
		this._deleteFailed = false;
		this.goToStep('review', true);
		this._ignoreMissing = true;

		const repoPath = this.repoPath;
		if (repoPath == null) return;

		this._repoPath = repoPath;
		this.fetchScan(repoPath);
	};

	private renderStatus(scan: BranchCleanupScan | undefined) {
		if (this._scan.loading.get()) {
			return html`<code-icon icon="loading" modifier="spin"></code-icon
				>${l10n.t('Checking branches and worktrees…')}`;
		}

		if (this._scan.error.get() != null) {
			return html`<code-icon icon="warning"></code-icon>${l10n.t("Branches and worktrees couldn't be checked")}`;
		}

		if (scan == null) return nothing;

		if (!scan.items.length) {
			return html`<code-icon icon="check"></code-icon>${l10n.t('Nothing to clean up')}`;
		}

		return formatPlural(
			l10n.t(
				'{safe, plural, one{{safe} safe to delete} other{{safe} safe to delete}}, {review, plural, one{{review} needs review} other{{review} need review}}',
			),
			{ safe: scan.summary.safe, review: scan.summary.review },
		);
	}

	private renderNotice(scan: BranchCleanupScan | undefined) {
		let message: unknown = nothing;
		let action: unknown = nothing;

		if (this._step === 'confirm') {
			if (this._repoChangedWhileConfirming) {
				message = l10n.t(
					"The repository changed since this check. Refresh to see what changed — each item is checked again before it's deleted.",
				);
				action = html`<gl-button appearance="secondary" density="compact" @click=${this.onRefresh}
					>${l10n.t('Refresh')}</gl-button
				>`;
			}
		} else {
			const changed = scan?.items.filter(item => this._changed.has(getBranchCleanupItemKey(item))).length ?? 0;
			const missing = this._missing;
			if (changed || missing || this._planChanged) {
				message = html`${
					changed
						? formatPlural(
								l10n.t(
									'{count, plural, one{{count} item changed since it was selected and was deselected.} other{{count} items changed since they were selected and were deselected.}}',
								),
								{ count: changed },
							)
						: nothing
				}
				${
					missing
						? formatPlural(
								l10n.t(
									'{count, plural, one{{count} selected item is no longer offered for cleanup.} other{{count} selected items are no longer offered for cleanup.}}',
								),
								{ count: missing },
							)
						: nothing
				}
				${this._planChanged ? l10n.t('The plan changed while you were confirming it — please review it again.') : nothing}`;
				action = html`<gl-button
					appearance="toolbar"
					density="compact"
					tooltip=${l10n.t('Dismiss')}
					aria-label=${l10n.t('Dismiss')}
					@click=${this.onDismissNotice}
				>
					<code-icon icon="close"></code-icon>
				</gl-button>`;
			}
		}

		return html`<div class="notice" ?hidden=${action === nothing}>
			<code-icon icon="info"></code-icon>
			<span class="notice__text" role="status" aria-live="polite">${message}</span>
			${action}
		</div>`;
	}

	private renderKind(item: BranchCleanupScanItem) {
		return item.kind === 'safe'
			? html`<span class="kind" data-kind="safe"
					><code-icon icon="pass"></code-icon> ${l10n.t('Safe to delete')}</span
				>`
			: html`<span class="kind" data-kind="review"
					><code-icon icon="warning"></code-icon> ${l10n.t('Needs review')}</span
				>`;
	}

	private renderUpstream(item: BranchCleanupScanItem) {
		const { upstream } = item;
		if (upstream == null) {
			return item.type === 'branch' ? html`<span class="muted">${l10n.t('No upstream')}</span>` : nothing;
		}

		return upstream.state === 'tracking'
			? renderRefName(upstream.name)
			: html`<span class="muted">${renderRefName(l10n.t('{0} (gone)', upstream.name), true)}</span>`;
	}

	private renderItem(item: BranchCleanupScanItem) {
		const key = getBranchCleanupItemKey(item);
		const changed = this._changed.has(key);
		return html`<tr ?data-changed=${changed}>
			<td class="select">
				<gl-checkbox
					class="check"
					.value=${key}
					.checked=${this._selected.has(key)}
					@gl-change-value=${this.onItemSelectedChange}
					><span class="sr-only">${l10n.t('Select {0}', item.name)}</span></gl-checkbox
				>
			</td>
			<th scope="row" class="row-header">
				<span class="name">
					<code-icon icon=${item.type === 'worktree' ? 'gl-worktree' : 'git-branch'}></code-icon
					><span class="name-text">${renderRefName(item.name)}</span>
				</span>
				${
					item.worktree != null
						? html`<span class="sublabel">
								<code-icon icon="gl-worktree"></code-icon>${item.worktree.path}
							</span>`
						: nothing
				}
				${
					item.worktree?.agentActive
						? html`<span class="sublabel" data-tone="warning">
								<code-icon icon="robot"></code-icon>${l10n.t('Known agent session attached')}
							</span>`
						: nothing
				}
				${
					changed
						? html`<span class="sublabel" data-tone="warning">
								<code-icon icon="history"></code-icon>${l10n.t('Changed since it was selected')}
							</span>`
						: nothing
				}
			</th>
			<td>${this.renderKind(item)}</td>
			<td>
				<ul class="reasons">
					${item.reasons.map(reason => html`<li>${getBranchCleanupReasonLabel(reason, item.mergedInto)}</li>`)}
				</ul>
			</td>
			<td class="date">
				${item.lastCommitDate != null ? html`<formatted-date .date=${new Date(item.lastCommitDate)}></formatted-date>` : nothing}
			</td>
			<td class="upstream">${this.renderUpstream(item)}</td>
		</tr>`;
	}

	private renderReview(scan: BranchCleanupScan) {
		const counts = countBranchCleanupItems(scan.items, this._query);
		const visible = filterBranchCleanupItems(scan.items, this._filter, this._query);
		const selectedItems = this.getSelectedItems(scan);
		const selectAll = getBranchCleanupSelectAllState(visible, this._selected);

		return html`
			<div class="filters">
				<gl-segmented-control
					label=${l10n.t('Show')}
					.options=${[
						{ value: 'safe', label: l10n.t('Safe ({0})', counts.safe) },
						{ value: 'review', label: l10n.t('Needs review ({0})', counts.review) },
						{ value: 'all', label: l10n.t('All ({0})', counts.all) },
					]}
					.value=${this._filter}
					@gl-change-value=${this.onFilterChange}
				></gl-segmented-control>
				<input
					class="search"
					type="search"
					spellcheck="false"
					autocomplete="off"
					placeholder=${l10n.t('Filter by name')}
					aria-label=${l10n.t('Filter by name')}
					.value=${this._query}
					@input=${this.onQueryInput}
				/>
			</div>
			<div class="body scrollable" aria-busy=${this._scan.loading.get() ? 'true' : 'false'}>
				<table>
					<caption class="sr-only">
						${l10n.t('Branches and worktrees to clean up')}
					</caption>
					<thead>
						<tr>
							<th scope="col" class="select">
								<gl-checkbox
									class="check"
									.checked=${selectAll === 'all'}
									.indeterminate=${selectAll === 'some'}
									?disabled=${!visible.length}
									@gl-change-value=${this.onVisibleSelectedChange}
									><span class="sr-only">${l10n.t('Select all shown')}</span></gl-checkbox
								>
							</th>
							<th scope="col">${l10n.t('Name')}</th>
							<th scope="col">${l10n.t('Status')}</th>
							<th scope="col">${l10n.t('Reasons')}</th>
							<th scope="col">${l10n.t('Last Commit')}</th>
							<th scope="col">${l10n.t('Upstream')}</th>
						</tr>
					</thead>
					<tbody>
						${
							visible.length
								? visible.map(item => this.renderItem(item))
								: html`<tr>
										<td class="empty" colspan="6">${l10n.t('No branches or worktrees match')}</td>
									</tr>`
						}
					</tbody>
				</table>
			</div>
			<div class="footer">
				<gl-checkbox .checked=${this._deleteRemotes} @gl-change-value=${this.onDeleteRemotesChange}
					>${formatPlural(
						l10n.t(
							'{count, plural, one{Also delete remote branches ({count} affected)} other{Also delete remote branches ({count} affected)}}',
						),
						{ count: countBranchCleanupRemoteBranches(selectedItems) },
					)}</gl-checkbox
				>
				<span class="footer__count" role="status" aria-live="polite" aria-atomic="true"
					>${formatPlural(l10n.t('{count, plural, one{{count} selected} other{{count} selected}}'), {
						count: selectedItems.length,
					})}</span
				>
				<gl-button class="continue" ?disabled=${!selectedItems.length} @click=${this.onContinue}
					>${l10n.t('Continue')}</gl-button
				>
			</div>
		`;
	}

	private renderPlanItem(item: BranchCleanupScanItem, detail: string | undefined) {
		return html`<li class="plan-item">
			<code-icon icon=${item.type === 'worktree' ? 'gl-worktree' : 'git-branch'}></code-icon>
			<span class="plan-item__text">
				<span>${item.name}</span>
				${detail != null ? html`<span class="plan-item__detail">${detail}</span>` : nothing}
				${
					item.worktree != null
						? html`<span class="plan-item__detail"
								>${
									hasBranchCleanupWorktreeFolder(item)
										? l10n.t(
												'Its worktree folder is deleted too, including any ignored files: {0}',
												item.worktree.path,
											)
										: item.worktree.path
								}</span
							>`
						: nothing
				}
			</span>
			${this.renderRemoveButton(item)}
		</li>`;
	}

	private renderRemoveButton(item: BranchCleanupScanItem) {
		const label = l10n.t('Remove {0} from the plan', item.name);
		return html`<gl-button
			appearance="toolbar"
			density="compact"
			data-key=${getBranchCleanupItemKey(item)}
			tooltip=${label}
			aria-label=${label}
			@click=${this.onRemoveFromPlan}
		>
			<code-icon icon="close"></code-icon>
		</gl-button>`;
	}

	private renderPlanGroup(
		id: string,
		title: string,
		tone: 'ok' | 'warning' | undefined,
		icon: string,
		items: readonly BranchCleanupScanItem[],
		renderItems: (items: readonly BranchCleanupScanItem[]) => unknown,
		description?: string,
	) {
		if (!items.length) return nothing;

		return html`<section class="group" data-tone=${tone ?? nothing} aria-labelledby="plan-${id}">
			<h4 class="group__title" id="plan-${id}"><code-icon icon=${icon}></code-icon>${title}</h4>
			${description != null ? html`<p class="group__description">${description}</p>` : nothing}
			<ul class="group__items">
				${renderItems(items)}
			</ul>
		</section>`;
	}

	private renderConfirm(plan: BranchCleanupPlan) {
		const deleteCount = getBranchCleanupPlanDeleteCount(plan);
		return html`
			<div class="body scrollable" aria-busy=${this._scan.loading.get() ? 'true' : 'false'}>
				<h3 class="step-title" tabindex="-1">${l10n.t('Confirm Deletion')}</h3>
				${this.renderPlanGroup(
					'nothing-lost',
					l10n.t('Deleted, nothing lost'),
					'ok',
					'pass',
					plan.nothingLost,
					items => items.map(item => this.renderPlanItem(item, undefined)),
					plan.nothingLostWorktreeFolders
						? l10n.t('Worktree folders are deleted along with any git-ignored files in them.')
						: undefined,
				)}
				${this.renderPlanGroup(
					'unmerged',
					l10n.t('Unmerged commits will be lost'),
					'warning',
					'warning',
					plan.unmergedCommits,
					items =>
						items.map(item =>
							this.renderPlanItem(
								item,
								item.type === 'worktree'
									? getBranchCleanupReasonLabel('worktreeDetachedUnreachable', undefined)
									: item.ownCommits != null
										? formatPlural(
												l10n.t(
													'{count, plural, one{{count} commit only on this branch} other{{count} commits only on this branch}}',
												),
												{ count: item.ownCommits },
											)
										: l10n.t('Unknown number of commits'),
							),
						),
				)}
				${this.renderPlanGroup(
					'changes',
					l10n.t('Worktrees with uncommitted changes — changes will be lost'),
					'warning',
					'warning',
					plan.uncommittedChanges,
					items =>
						items.map(item =>
							this.renderPlanItem(
								item,
								getBranchCleanupReasonLabel(
									item.reasons.includes('worktreeHasChanges')
										? 'worktreeHasChanges'
										: 'worktreeChangesUnknown',
									undefined,
								),
							),
						),
				)}
				${this.renderPlanGroup(
					'agents',
					l10n.t('Worktree has a known agent session — deleting it may interrupt the agent'),
					'warning',
					'robot',
					plan.agentSessions,
					items => items.map(item => this.renderPlanItem(item, undefined)),
					l10n.t('The worktree folder can be recreated, but unmerged commits and uncommitted files cannot.'),
				)}
				${this.renderPlanGroup(
					'remotes',
					l10n.t('Remote branches deleted'),
					undefined,
					'cloud',
					plan.remoteBranches,
					items =>
						items.map(
							item =>
								html`<li class="plan-item">
									<code-icon icon="cloud"></code-icon>
									<span class="plan-item__text">
										<span>${item.upstream?.name}</span>
										<span class="plan-item__detail">${l10n.t('Upstream of {0}', item.name)}</span>
									</span>
									${this.renderRemoveButton(item)}
								</li>`,
						),
				)}
				${this.renderPlanGroup(
					'locked',
					l10n.t('Skipped — locked worktrees'),
					undefined,
					'lock',
					plan.lockedWorktrees,
					items =>
						items.map(item =>
							this.renderPlanItem(item, l10n.t('Locked worktree — will be skipped until unlocked')),
						),
				)}
			</div>
			<div class="footer">
				<gl-button appearance="secondary" @click=${this.onBack}>${l10n.t('Back')}</gl-button>
				<gl-button
					variant="danger"
					?disabled=${this._scan.loading.get() || !deleteCount}
					@click=${this.onDelete}
					>${formatPlural(l10n.t('{count, plural, one{Delete {count} item} other{Delete {count} items}}'), {
						count: deleteCount,
					})}</gl-button
				>
			</div>
		`;
	}

	private renderDeleteStatusIcon(item: BranchCleanupDeleteItem) {
		switch (item.status) {
			case 'pending':
				return html`<code-icon icon="circle-large-outline" aria-hidden="true"></code-icon
					><span class="sr-only">${l10n.t('Waiting')}</span>`;
			case 'running':
				return html`<code-icon icon="loading" modifier="spin" aria-hidden="true"></code-icon
					><span class="sr-only">${l10n.t('Deleting')}</span>`;
			case 'deleted':
				return html`<code-icon class="status-ok" icon="pass" aria-hidden="true"></code-icon
					><span class="sr-only">${l10n.t('Deleted')}</span>`;
			case 'failed':
				return html`<code-icon class="status-error" icon="error" aria-hidden="true"></code-icon
					><span class="sr-only">${l10n.t('Failed')}</span>`;
			case 'skipped':
				return html`<code-icon class="status-warning" icon="circle-slash" aria-hidden="true"></code-icon
					><span class="sr-only">${l10n.t('Skipped')}</span>`;
		}
	}

	private renderDeleteItem(item: BranchCleanupDeleteItem, details: readonly (string | undefined)[]) {
		return html`<li class="plan-item">
			${this.renderDeleteStatusIcon(item)}
			<span class="plan-item__text">
				<span class="name">
					<code-icon icon=${item.type === 'worktree' ? 'gl-worktree' : 'git-branch'}></code-icon>${item.name}
				</span>
				${details.map(detail => (detail != null ? html`<span class="plan-item__detail">${detail}</span>` : nothing))}
			</span>
		</li>`;
	}

	private getDeleteItemDetails(item: BranchCleanupDeleteItem): (string | undefined)[] {
		const reason =
			item.reason != null
				? item.status === 'failed'
					? (item.message ?? getBranchCleanupDeleteReasonLabel(item.reason))
					: getBranchCleanupDeleteReasonLabel(item.reason)
				: undefined;

		let worktree: string | undefined;
		if (item.worktreeRemoved && item.type === 'branch') {
			worktree =
				item.status === 'deleted'
					? l10n.t('Its worktree folder was removed too: {0}', item.worktreePath ?? '')
					: l10n.t('Its worktree folder was removed, but the branch was kept: {0}', item.worktreePath ?? '');
		}
		return [reason, worktree];
	}

	private renderResultGroup(
		id: string,
		title: string,
		tone: 'ok' | 'warning' | undefined,
		icon: string,
		items: readonly BranchCleanupDeleteItem[],
		renderItem: (item: BranchCleanupDeleteItem) => unknown,
	) {
		if (!items.length) return nothing;

		return html`<section class="group" data-tone=${tone ?? nothing} aria-labelledby="result-${id}">
			<h4 class="group__title" id="result-${id}"><code-icon icon=${icon}></code-icon>${title}</h4>
			<ul class="group__items">
				${items.map(renderItem)}
			</ul>
		</section>`;
	}

	private renderRemoteResult(item: BranchCleanupDeleteItem) {
		const remote = item.remote;
		if (remote == null) return nothing;

		let detail: string;
		let icon: string;
		let iconClass: string;
		switch (remote.status) {
			case 'deleted':
				detail = l10n.t('Deleted from the remote');
				icon = 'pass';
				iconClass = 'status-ok';
				break;
			case 'failed':
				detail =
					remote.message ??
					(remote.reason != null ? getBranchCleanupRemoteDeleteReasonLabel(remote.reason) : '');
				icon = 'error';
				iconClass = 'status-error';
				break;
			default:
				detail = remote.reason != null ? getBranchCleanupRemoteDeleteReasonLabel(remote.reason) : '';
				icon = 'circle-slash';
				iconClass = 'status-warning';
				break;
		}

		return html`<li class="plan-item">
			<code-icon class=${iconClass} icon=${icon} aria-hidden="true"></code-icon>
			<span class="plan-item__text">
				<span>${remote.name}</span>
				<span class="plan-item__detail">${detail}</span>
				<span class="plan-item__detail">${l10n.t('Upstream of {0}', item.name)}</span>
			</span>
		</li>`;
	}

	private renderProgress() {
		const result = this._deleteResult;
		const { completed, total } = getBranchCleanupDeleteProgress(result);
		const cancelling = this._cancelling || activeDelete?.controller.signal.aborted === true;
		const canCancel = activeDelete?.repoPath === this._repoPath;

		const statusText = (done: number) =>
			total
				? formatPlural(
						l10n.t(
							'{total, plural, one{Deleting {current} of {total}…} other{Deleting {current} of {total}…}}',
						),
						{ current: Math.min(done + 1, total), total: total },
					)
				: l10n.t('Preparing to delete…');

		return html`
			<div class="body scrollable">
				<h3 class="step-title" tabindex="-1">${l10n.t('Deleting Branches and Worktrees')}</h3>
				<p class="progress__status" aria-hidden="true">${statusText(completed)}</p>
				<p class="sr-only" role="status" aria-live="polite">
					${statusText(getBranchCleanupAnnouncedProgress(completed, total))}
				</p>
				<progress
					class="progress__bar"
					max=${Math.max(total, 1)}
					.value=${completed}
					aria-label=${l10n.t('Deletion progress')}
				></progress>
				<ul class="group__items">
					${(result?.items ?? []).map(item =>
						this.renderDeleteItem(item, item.status === 'pending' ? [] : this.getDeleteItemDetails(item)),
					)}
				</ul>
			</div>
			<div class="footer">
				<gl-button appearance="secondary" ?disabled=${cancelling || !canCancel} @click=${this.onCancel}
					>${cancelling ? l10n.t('Cancelling…') : l10n.t('Cancel')}</gl-button
				>
			</div>
		`;
	}

	private renderResult() {
		const result = this._deleteResult;
		if (result == null) {
			return html`
				<div class="body scrollable">
					<h3 class="step-title" tabindex="-1">${l10n.t('Cleanup Incomplete')}</h3>
					<p class="group__description">
						${l10n.t("The cleanup couldn't be completed. Check again to see what is left.")}
					</p>
				</div>
				<div class="footer">
					<gl-button @click=${this.onDone}>${l10n.t('Review Remaining')}</gl-button>
				</div>
			`;
		}

		const groups = groupBranchCleanupDeleteResult(result);
		const { totals } = result;
		const incomplete = this._deleteFailed || result.completedAt == null;
		const renderWithDetails = (item: BranchCleanupDeleteItem) =>
			this.renderDeleteItem(item, this.getDeleteItemDetails(item));

		return html`
			<div class="body scrollable">
				<h3 class="step-title" tabindex="-1" aria-describedby="result-summary">
					${
						incomplete
							? l10n.t('Cleanup Incomplete')
							: result.cancelled
								? l10n.t('Cleanup Cancelled')
								: l10n.t('Cleanup Complete')
					}
				</h3>
				${
					incomplete
						? html`<p class="group__description">
								${l10n.t("The cleanup couldn't be completed. Check again to see what is left.")}
							</p>`
						: nothing
				}
				<p class="result__summary" id="result-summary">
					${formatPlural(
						l10n.t(
							'{deleted, plural, one{{deleted} deleted} other{{deleted} deleted}}, {skipped, plural, one{{skipped} skipped} other{{skipped} skipped}}, {failed, plural, one{{failed} failed} other{{failed} failed}}',
						),
						{ deleted: totals.deleted, skipped: totals.skipped, failed: totals.failed },
					)}
				</p>
				${this.renderResultGroup('failed', l10n.t('Failed'), 'warning', 'error', groups.failed, renderWithDetails)}
				${this.renderResultGroup(
					'skipped',
					l10n.t('Skipped'),
					'warning',
					'circle-slash',
					groups.skipped,
					renderWithDetails,
				)}
				${
					groups.deleted.length > collapsedDeletedLimit
						? html`<details class="group" data-tone="ok">
								<summary class="group__summary">
									<code-icon icon="pass"></code-icon> ${formatPlural(
										l10n.t('{count, plural, one{{count} deleted} other{{count} deleted}}'),
										{ count: groups.deleted.length },
									)}
								</summary>
								<ul class="group__items">
									${groups.deleted.map(renderWithDetails)}
								</ul>
							</details>`
						: this.renderResultGroup(
								'deleted',
								l10n.t('Deleted'),
								'ok',
								'pass',
								groups.deleted,
								renderWithDetails,
							)
				}
				${this.renderResultGroup(
					'remotes',
					l10n.t('Remote Branches'),
					undefined,
					'cloud',
					groups.remotes,
					item => this.renderRemoteResult(item),
				)}
			</div>
			<div class="footer">
				<gl-button @click=${this.onDone}
					>${
						incomplete || hasBranchCleanupDeleteLeftovers(result)
							? l10n.t('Review Remaining')
							: l10n.t('Done')
					}</gl-button
				>
			</div>
		`;
	}

	override render(): unknown {
		if (this._step === 'progress') return this.renderProgress();
		if (this._step === 'result') return this.renderResult();

		const scan = this.loadedScan;

		return html`
			<div class="toolbar">
				<p class="toolbar__status" role="status" aria-live="polite">${this.renderStatus(scan)}</p>
				<gl-button
					class="toolbar__refresh"
					appearance="toolbar"
					tooltip=${l10n.t('Refresh')}
					aria-label=${l10n.t('Refresh')}
					?disabled=${this._scan.loading.get()}
					@click=${this.onRefresh}
				>
					<code-icon icon="refresh"></code-icon>
				</gl-button>
			</div>
			${this.renderNotice(scan)}
			${
				scan?.items.length
					? this._step === 'confirm'
						? this.renderConfirm(this.getPlan(scan))
						: this.renderReview(scan)
					: nothing
			}
		`;
	}
}

declare global {
	interface HTMLElementTagNameMap {
		'gl-graph-branch-cleanup': GlGraphBranchCleanup;
	}
}
