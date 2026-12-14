import type { TextEditor, Uri } from 'vscode';
import { l10n } from 'vscode';
import type { GitReference } from '@gitlens/git/models/reference.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import { getBranchNameAndRemote } from '@gitlens/git/utils/branch.utils.js';
import { createReference } from '@gitlens/git/utils/reference.utils.js';
import { Logger } from '@gitlens/utils/logger.js';
import { normalizePath } from '@gitlens/utils/path.js';
import type { StoredNamedRef } from '../constants.storage.js';
import type { Container } from '../container.js';
import { GitUri } from '../git/gitUri.js';
import { showGenericErrorMessage } from '../messages.js';
import { showReferencePicker2 } from '../quickpicks/referencePicker.js';
import { showRemotePicker } from '../quickpicks/remotePicker.js';
import { getBestRepositoryOrShowPicker } from '../quickpicks/repositoryPicker.js';
import { command } from '../system/-webview/command.js';
import { getEffectiveSelection } from '../system/-webview/vscode/range.js';
import { DeepLinkType, refTypeToDeepLinkType } from '../uris/deepLinks/deepLink.js';
import { ActiveEditorCommand } from './commandBase.js';
import { getCommandUri } from './commandBase.utils.js';
import type { CommandContext } from './commandContext.js';
import {
	isCommandContextEditorLine,
	isCommandContextViewNodeHasBranch,
	isCommandContextViewNodeHasCommit,
	isCommandContextViewNodeHasComparison,
	isCommandContextViewNodeHasRemote,
	isCommandContextViewNodeHasTag,
	isCommandContextViewNodeHasWorkspace,
} from './commandContext.utils.js';

export interface CopyDeepLinkCommandArgs {
	refOrRepoPath?: GitReference | string;
	compareRef?: StoredNamedRef;
	compareWithRef?: StoredNamedRef;
	remote?: string;
	prePickRemote?: boolean;
	workspaceId?: string;
}

@command()
export class CopyDeepLinkCommand extends ActiveEditorCommand {
	constructor(private readonly container: Container) {
		super([
			'gitlens.copyDeepLinkToBranch',
			'gitlens.copyDeepLinkToCommit',
			'gitlens.copyDeepLinkToRepo',
			'gitlens.copyDeepLinkToTag',
			'gitlens.copyDeepLinkToComparison',
			'gitlens.copyDeepLinkToWorkspace',
		]);
	}

	protected override preExecute(context: CommandContext, args?: CopyDeepLinkCommandArgs): Promise<void> {
		if (args == null) {
			if (isCommandContextViewNodeHasCommit(context)) {
				args = { refOrRepoPath: context.node.commit };
			} else if (isCommandContextViewNodeHasComparison(context)) {
				args = {
					refOrRepoPath: context.node.uri.fsPath,
					compareRef: context.node.compareRef,
					compareWithRef: context.node.compareWithRef,
				};
			} else if (isCommandContextViewNodeHasBranch(context)) {
				if (context.command === 'gitlens.copyDeepLinkToRepo') {
					args = {
						refOrRepoPath: context.node.branch.repoPath,
						remote: context.node.branch.remoteName,
					};
				} else {
					args = { refOrRepoPath: context.node.branch };
				}
			} else if (isCommandContextViewNodeHasTag(context)) {
				args = { refOrRepoPath: context.node.tag };
			} else if (isCommandContextViewNodeHasRemote(context)) {
				args = { refOrRepoPath: context.node.remote.repoPath, remote: context.node.remote.name };
			} else if (isCommandContextViewNodeHasWorkspace(context)) {
				args = { workspaceId: context.node.workspace.id };
			}
		}

		return this.execute(context.editor, context.uri, args);
	}

	async execute(editor?: TextEditor, uri?: Uri, args?: CopyDeepLinkCommandArgs): Promise<void> {
		args = { ...args };

		if (args.workspaceId != null) {
			try {
				await this.container.deepLinks.copyDeepLinkUrl(args.workspaceId);
			} catch (ex) {
				Logger.error(ex, 'CopyDeepLinkCommand');
				void showGenericErrorMessage(l10n.t('Unable to copy link'));
			}
			return;
		}

		let type;
		let repoPath;
		if (args?.refOrRepoPath == null) {
			uri = getCommandUri(uri, editor);
			const gitUri = uri != null ? await GitUri.fromUri(uri) : undefined;

			type = DeepLinkType.Repository;
			repoPath = (await getBestRepositoryOrShowPicker(this.container, gitUri, editor, getCopyLinkTitle(type)))
				?.path;
		} else if (typeof args.refOrRepoPath === 'string') {
			type = args.compareRef == null ? DeepLinkType.Repository : DeepLinkType.Comparison;
			repoPath = args.refOrRepoPath;
			args.refOrRepoPath = undefined;
		} else {
			type = refTypeToDeepLinkType(args.refOrRepoPath.refType);
			repoPath = args.refOrRepoPath.repoPath;
		}
		if (!repoPath) return;

		if (!args.remote) {
			if (args.refOrRepoPath?.refType === 'branch') {
				// If the branch is remote, or has an upstream, pre-select the remote
				if (args.refOrRepoPath.remote || args.refOrRepoPath.upstream?.name != null) {
					const [branchName, remoteName] = getBranchNameAndRemote(args.refOrRepoPath);
					if (branchName != null && remoteName != null) {
						args.remote = remoteName;
						args.prePickRemote = true;
					}
				}
			}
		}

		try {
			let chosenRemote;
			const remotes = await this.container.git.getRepositoryService(repoPath).remotes.getRemotes({ sort: true });
			const defaultRemote = remotes.find((r: GitRemote) => r.default);
			if (args.remote && !args.prePickRemote) {
				chosenRemote = remotes.find((r: GitRemote) => r.name === args?.remote);
			} else if (defaultRemote != null) {
				chosenRemote = defaultRemote;
			} else {
				const pick = await showRemotePicker(
					getCopyLinkTitle(type),
					l10n.t('Choose which remote to copy the link for'),
					remotes,
					{
						autoPick: true,
						picked: args.remote,
						setDefault: true,
					},
				);
				if (pick == null) return;

				chosenRemote = pick;
			}

			if (chosenRemote == null) return;

			if (args.refOrRepoPath == null) {
				await this.container.deepLinks.copyDeepLinkUrl(
					repoPath,
					chosenRemote.url,
					args.compareRef,
					args.compareWithRef,
				);
			} else {
				await this.container.deepLinks.copyDeepLinkUrl(args.refOrRepoPath, chosenRemote.url);
			}
		} catch (ex) {
			Logger.error(ex, 'CopyDeepLinkCommand');
			void showGenericErrorMessage(l10n.t('Unable to copy link'));
		}
	}
}

export interface CopyFileDeepLinkCommandArgs {
	ref?: GitReference;
	filePath?: string;
	lines?: number[];
	repoPath?: string;
	remote?: string;
	prePickRemote?: boolean;
	chooseRef?: boolean;
}

@command()
export class CopyFileDeepLinkCommand extends ActiveEditorCommand {
	constructor(private readonly container: Container) {
		super(['gitlens.copyDeepLinkToFile', 'gitlens.copyDeepLinkToFileAtRevision', 'gitlens.copyDeepLinkToLines']);
	}

	protected override preExecute(context: CommandContext, args?: CopyFileDeepLinkCommandArgs): Promise<void> {
		args ??= {};

		if (args.ref == null && context.command === 'gitlens.copyDeepLinkToFileAtRevision') {
			args.chooseRef = true;
		}

		if (args.lines == null && context.command === 'gitlens.copyDeepLinkToLines') {
			let lines: number[] | undefined;
			if (isCommandContextEditorLine(context) && context.line != null) {
				lines = [context.line + 1];
			} else if (context.editor?.selection != null && !context.editor.selection.isEmpty) {
				const { start, end } = getEffectiveSelection(context.editor.selection);
				const startLine = start.line + 1;
				const endLine = end.line + 1;
				lines = startLine === endLine ? [startLine] : [startLine, endLine];
			}

			args.lines = lines;
		}

		return this.execute(context.editor, context.uri, args);
	}

	async execute(editor?: TextEditor, uri?: Uri, args?: CopyFileDeepLinkCommandArgs): Promise<void> {
		args = { ...args };

		const type = DeepLinkType.File;
		let repoPath = args?.repoPath;
		let filePath = args?.filePath;
		let ref = args?.ref;
		if (repoPath == null || filePath == null || ref == null) {
			uri = getCommandUri(uri, editor);
			const gitUri = uri != null ? await GitUri.fromUri(uri) : undefined;
			if (gitUri?.path == null || gitUri?.repoPath == null) return;

			repoPath ??= gitUri.repoPath;

			filePath ??= gitUri?.fsPath;

			if (args?.chooseRef !== true && ref == null && repoPath != null && gitUri?.sha != null) {
				ref = createReference(gitUri.sha, repoPath, { refType: 'revision' });
			}

			if (repoPath == null || filePath == null) return;

			repoPath = normalizePath(repoPath);
			filePath = normalizePath(filePath);

			if (!filePath.startsWith(repoPath)) {
				Logger.error(
					`CopyFileDeepLinkCommand: File path ${filePath} is not contained in repo path ${repoPath}`,
				);

				void showGenericErrorMessage(l10n.t('Unable to copy file link'));
			}

			filePath = filePath.substring(repoPath.length + 1);
			if (filePath.startsWith('/')) {
				filePath = filePath.substring(1);
			}
		}

		if (!repoPath || !filePath) return;

		if (args?.chooseRef) {
			const result = await showReferencePicker2(
				repoPath,
				l10n.t('Copy Link to {0} at Reference', filePath),
				l10n.t('Choose a reference (branch, tag, etc) to copy the file link for'),
				{
					allowedAdditionalInput: { rev: true },
					include: ['branches', 'tags', 'workingTree', 'HEAD'],
				},
			);

			if (result.value == null) {
				return;
			} else if (result.value.ref === '') {
				ref = undefined;
			} else {
				ref = result.value;
			}
		}

		if (!args.remote) {
			if (args.ref?.refType === 'branch') {
				// If the branch is remote, or has an upstream, pre-select the remote
				if (args.ref.remote || args.ref.upstream?.name != null) {
					const [branchName, remoteName] = getBranchNameAndRemote(args.ref);
					if (branchName != null && remoteName != null) {
						args.remote = remoteName;
						args.prePickRemote = true;
					}
				}
			}
		}

		try {
			let chosenRemote;
			const remotes = await this.container.git.getRepositoryService(repoPath).remotes.getRemotes({ sort: true });
			const defaultRemote = remotes.find((r: GitRemote) => r.default);
			if (args.remote && !args.prePickRemote) {
				chosenRemote = remotes.find((r: GitRemote) => r.name === args?.remote);
			} else if (defaultRemote != null) {
				chosenRemote = defaultRemote;
			} else {
				const pick = await showRemotePicker(
					getCopyLinkTitle(type),
					l10n.t('Choose which remote to copy the link for'),
					remotes,
					{
						autoPick: true,
						picked: args.remote,
						setDefault: true,
					},
				);
				if (pick == null) return;

				chosenRemote = pick;
			}

			if (chosenRemote == null) return;

			await this.container.deepLinks.copyFileDeepLinkUrl(repoPath, filePath, chosenRemote.url, args.lines, ref);
		} catch (ex) {
			Logger.error(ex, 'CopyFileDeepLinkCommand');
			void showGenericErrorMessage(l10n.t('Unable to copy file link'));
		}
	}
}

function getCopyLinkTitle(type: DeepLinkType): string {
	switch (type) {
		case DeepLinkType.Branch:
			return l10n.t('Copy Link to Branch');
		case DeepLinkType.Command:
			return l10n.t('Copy Link to Command');
		case DeepLinkType.Commit:
			return l10n.t('Copy Link to Commit');
		case DeepLinkType.Comparison:
			return l10n.t('Copy Link to Comparison');
		case DeepLinkType.Draft:
			return l10n.t('Copy Link to Cloud Patch');
		case DeepLinkType.File:
			return l10n.t('Copy Link to File');
		case DeepLinkType.Integrations:
			return l10n.t('Copy Link to Integrations');
		case DeepLinkType.Repository:
			return l10n.t('Copy Link to Repository');
		case DeepLinkType.Tag:
			return l10n.t('Copy Link to Tag');
		case DeepLinkType.Workspace:
			return l10n.t('Copy Link to Workspace');
		default:
			return l10n.t('Copy Link');
	}
}
