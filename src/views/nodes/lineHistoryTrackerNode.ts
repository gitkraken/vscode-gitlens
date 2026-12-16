import type { Selection, TextEditorSelectionChangeEvent } from 'vscode';
import { Disposable, l10n, TreeItem, TreeItemCollapsibleState, window } from 'vscode';
import { deletedOrMissing } from '@gitlens/git/models/revision.js';
import { isBranchReference } from '@gitlens/git/utils/reference.utils.js';
import { isSha } from '@gitlens/git/utils/revision.utils.js';
import { debounce } from '@gitlens/utils/debounce.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { weakEvent } from '@gitlens/utils/event.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { areUrisEqual } from '@gitlens/utils/uri.js';
import type { GitCommitish } from '../../git/gitUri.js';
import { GitUri, unknownGitUri } from '../../git/gitUri.js';
import { showReferencePicker } from '../../quickpicks/referencePicker.js';
import { setContext } from '../../system/-webview/context.js';
import { hasSameEffectiveLines } from '../../system/-webview/vscode/range.js';
import { gate } from '../../system/decorators/gate.js';
import type { LinesChangeEvent } from '../../trackers/lineTracker.js';
import type { FileHistoryView } from '../fileHistoryView.js';
import type { LineHistoryView } from '../lineHistoryView.js';
import { SubscribeableViewNode } from './abstract/subscribeableViewNode.js';
import type { ViewNode } from './abstract/viewNode.js';
import { ContextValues } from './abstract/viewNode.js';
import { LineHistoryNode } from './lineHistoryNode.js';

export class LineHistoryTrackerNode extends SubscribeableViewNode<
	'line-history-tracker',
	FileHistoryView | LineHistoryView
> {
	private _base: string | undefined;
	private _editorContents: string | undefined;
	private _selection: Selection | undefined;

	constructor(view: FileHistoryView | LineHistoryView) {
		super('line-history-tracker', unknownGitUri, view);
	}

	override dispose(): void {
		super.dispose();
		this.child = undefined;
	}

	private _child: LineHistoryNode | undefined;
	protected get child(): LineHistoryNode | undefined {
		return this._child;
	}
	protected set child(value: LineHistoryNode | undefined) {
		if (this._child === value) return;

		this._child?.dispose();
		this._child = value;
	}

	protected override etag(): number {
		return 0;
	}

	get followingEditor(): boolean {
		return this.canSubscribe;
	}

	get hasUri(): boolean {
		return this._uri !== unknownGitUri && this._uri.repoPath != null;
	}

	async getChildren(): Promise<ViewNode[]> {
		this.view.message = undefined;

		if (this.child == null) {
			this.view.groupedLabel ??= l10n.t('line history');

			if (!this.hasUri) {
				this.view.description = this.view.grouped ? this.view.groupedLabel : undefined;

				this.view.message = l10n.t('There are no editors open that can provide line history information.');
				return [];
			}

			const selection = this._selection;
			const editorContents = this._editorContents;

			if (selection == null) {
				this.view.message = l10n.t('There was no selection provided for line history.');
				const file = `${this.uri.fileName}${
					this.uri.sha
						? ` ${this.uri.sha === deletedOrMissing ? this.uri.shortSha : `(${this.uri.shortSha})`}`
						: ''
				}`;
				if (this.view.groupedLabel) {
					this.view.description = !this.followingEditor
						? l10n.t('{group} • {file} (pinned)', { group: this.view.groupedLabel, file: file })
						: l10n.t('{group} • {file}', { group: this.view.groupedLabel, file: file });
				} else {
					this.view.description = !this.followingEditor ? l10n.t('{0} (pinned)', file) : file;
				}
				return [];
			}

			const commitish: GitCommitish = {
				...this.uri,
				repoPath: this.uri.repoPath!,
				sha: this.uri.sha ?? this._base,
			};
			const fileUri = new GitUri(this.uri, commitish);

			const svc = this.view.container.git.getRepositoryService(commitish.repoPath);

			let branch;
			if (!commitish.sha || commitish.sha === 'HEAD') {
				branch = await svc.branches.getBranch();
			} else if (!isSha(commitish.sha)) {
				branch = await svc.branches.getBranch(commitish.sha);
			}
			this.child = new LineHistoryNode(fileUri, this.view, this, branch, selection, editorContents);
		}

		return this.child.getChildren();
	}

	getTreeItem(): TreeItem {
		const item = new TreeItem(l10n.t('Line History'), TreeItemCollapsibleState.Expanded);
		item.contextValue = ContextValues.ActiveLineHistory;

		void this.ensureSubscription();

		return item;
	}

	@gate()
	@trace({ exit: true })
	override async refresh(reset: boolean = false): Promise<{ cancel: boolean }> {
		const scope = getScopedLogger();

		if (!this.canSubscribe) return { cancel: false };

		if (reset) {
			if (this._uri != null && this._uri !== unknownGitUri) {
				this.view.container.git.resetCachesForUri(this._uri, 'fileLog');
			}

			this.reset();
		}

		const updated = await this.updateUri();
		scope?.addExitInfo(`uri=${Logger.toLoggable(this._uri)}`);
		return { cancel: !updated };
	}

	@trace()
	protected async subscribe(): Promise<Disposable | undefined> {
		await this.updateUri();
		if (this.view.container.lineTracker.subscribed(this)) return undefined;

		const onLinesChanged = debounce(this.onLinesChanged.bind(this), 250);

		return this.view.container.lineTracker.subscribe(
			this,
			Disposable.from(
				weakEvent(
					this.view.container.lineTracker.onDidChangeActiveLines,
					(e: LinesChangeEvent) => {
						if (e.pending) return;

						onLinesChanged(e);
					},
					this,
				),
				weakEvent(
					window.onDidChangeTextEditorSelection,
					(e: TextEditorSelectionChangeEvent) => {
						// KEEP: LineTracker ignores a move within the same lines, but the effective range can change on one line
						if (e.textEditor !== window.activeTextEditor || this._selection == null) return;
						if (hasSameEffectiveLines(e.selections[0], this._selection)) return;

						onLinesChanged(e);
					},
					this,
				),
			),
		);
	}

	@trace({
		args: e => ({
			e:
				'textEditor' in e
					? `editor=${e.textEditor.document.uri.toString(true)}, selections=${e.selections
							.map(s => `[${s.anchor.line}:${s.anchor.character}-${s.active.line}:${s.active.character}]`)
							.join(',')}, reason=selection`
					: `editor=${e.editor?.document.uri.toString(true)}, selections=${e.selections
							?.map(s => `[${s.anchor}-${s.active}]`)
							.join(',')}, pending=${Boolean(e.pending)}, reason=${e.reason}`,
		}),
	})
	private onLinesChanged(_e: LinesChangeEvent | TextEditorSelectionChangeEvent) {
		void this.triggerChange();
	}

	@gate()
	@debug()
	async changeBase(): Promise<void> {
		const pick = await showReferencePicker(
			this.uri.repoPath!,
			l10n.t('Change Line History Base'),
			l10n.t('Choose a reference to set as the new base'),
			{
				allowedAdditionalInput: { rev: true },
				picked: this._base,
				sort: { branches: { current: true }, tags: {} },
			},
		);
		if (pick == null) return;

		if (isBranchReference(pick)) {
			const branch = await this.view.container.git.getRepositoryService(this.uri.repoPath!).branches.getBranch();
			this._base = branch?.name === pick.name ? undefined : pick.ref;
		} else {
			this._base = pick.ref;
		}
		if (this.child == null) return;

		this.setUri();
		await this.triggerChange();
	}

	@debug()
	setEditorFollowing(enabled: boolean): void {
		this.canSubscribe = enabled;
	}

	@trace()
	setUri(uri?: GitUri): void {
		this._uri = uri ?? unknownGitUri;
		void setContext('gitlens:views:fileHistory:canPin', this.hasUri);
	}

	private reset() {
		this.setUri();
		this._editorContents = undefined;
		this._selection = undefined;
		this.child = undefined;
	}

	private async updateUri(): Promise<boolean> {
		const editor = window.activeTextEditor;
		if (editor == null || !this.view.container.git.isTrackable(editor.document.uri)) {
			if (
				!this.hasUri ||
				(this.view.container.git.isTrackable(this.uri) &&
					window.visibleTextEditors.some(e => e.document?.uri.path === this.uri.path))
			) {
				return false;
			}

			this.reset();
			return true;
		}

		if (
			editor.document.uri.path === this.uri.path &&
			this._selection != null &&
			editor.selection.isEqual(this._selection)
		) {
			return false;
		}

		const gitUri = await GitUri.fromUri(editor.document.uri);

		if (
			this.hasUri &&
			areUrisEqual(gitUri, this.uri) &&
			this._selection != null &&
			editor.selection.isEqual(this._selection)
		) {
			return false;
		}

		// If we have no repoPath then don't attempt to use the Uri
		if (!gitUri.repoPath) {
			this.reset();
			return true;
		}

		this.setUri(gitUri);
		this._editorContents = editor.document.isDirty ? editor.document.getText() : undefined;
		this._selection = editor.selection;
		this.child = undefined;

		return true;
	}
}
