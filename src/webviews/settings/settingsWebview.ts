import type { ConfigurationChangeEvent, ViewColumn } from 'vscode';
import { ConfigurationTarget, Disposable, EventEmitter, l10n, workspace } from 'vscode';
import { GitCommit, GitCommitIdentity } from '@gitlens/git/models/commit.js';
import { GitFileChange } from '@gitlens/git/models/fileChange.js';
import { GitFileIndexStatus } from '@gitlens/git/models/fileStatus.js';
import { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { HiddenRefPatternEdit } from '@gitlens/git/utils/hiddenRefs.utils.js';
import { getHiddenRefPatternWrites } from '@gitlens/git/utils/hiddenRefs.utils.js';
import { sequentialize } from '@gitlens/utils/decorators/sequentialize.js';
import { map } from '@gitlens/utils/iterable.js';
import { fileUri, joinUriPath } from '@gitlens/utils/uri.js';
import { extensionPrefix } from '../../constants.js';
import type { WebviewTelemetryContext } from '../../constants.telemetry.js';
import type { Container } from '../../container.js';
import { getPresentableErrorMessage } from '../../errors.js';
import { CommitFormatter } from '../../git/formatters/commitFormatter.js';
import { StatusFileFormatter } from '../../git/formatters/statusFormatter.js';
import { createBranchNameFromIssue } from '../../plus/startWork/utils/-webview/startWork.utils.js';
import type { ConfigPath, CoreConfigPath } from '../../system/-webview/configuration.js';
import { configuration } from '../../system/-webview/configuration.js';
import { openSettingsEditor } from '../../system/-webview/vscode/editors.js';
import { droppedAnchorQueries } from '../apps/settings/categories/index.js';
import type { CustomConfigPath } from '../protocol.js';
import { assertsConfigKeyValue, isCustomConfigKey } from '../protocol.js';
import type { EventVisibilityBuffer, SubscriptionTracker } from '../rpc/eventVisibilityBuffer.js';
import { createRpcEventSubscription } from '../rpc/eventVisibilityBuffer.js';
import { createSharedServices } from '../rpc/services/common.js';
import { NotificationsRpcService } from '../rpc/services/notifications.js';
import { proxyServices } from '../rpc/services/proxy.js';
import { WalkthroughService } from '../rpc/walkthroughService.js';
import type { WebviewHost, WebviewProvider } from '../webviewProvider.js';
import type { State } from './protocol.js';
import type { SettingsWebviewShowingArgs } from './registration.js';
import type {
	AnchorRequestedEvent,
	GenerateFormatPreviewParams,
	GenerateFormatPreviewResult,
	SettingsConfigSnapshot,
	SettingsInitialContext,
	SettingsScope,
	SettingsServices,
	SettingsUpdateParams,
} from './settingsService.js';

export class SettingsWebviewProvider implements WebviewProvider<State, State, SettingsWebviewShowingArgs> {
	private readonly _disposable: Disposable;
	private _pendingAnchor: string | undefined;
	private _telemetryContext: Record<`context.${string}`, string | number | boolean | undefined> | undefined;

	private readonly _onAnchorRequested = new EventEmitter<AnchorRequestedEvent>();
	private readonly _onDidChangeConfig = new EventEmitter<SettingsConfigSnapshot>();

	constructor(
		protected readonly container: Container,
		protected readonly host: WebviewHost<'gitlens.settings'>,
	) {
		this._disposable = Disposable.from(
			this._onAnchorRequested,
			this._onDidChangeConfig,
			configuration.onDidChangeAny(this.onAnyConfigurationChanged, this),
		);
	}

	dispose(): void {
		this._disposable.dispose();
	}

	getTelemetryContext(): WebviewTelemetryContext {
		return {
			...this.host.getTelemetryContext(),
			...this._telemetryContext,
		};
	}

	includeBootstrap(): State {
		// Webview fetches all data via RPC — bootstrap only provides metadata
		return this.host.baseWebviewState;
	}

	onShowing(
		loading: boolean,
		_options: { column?: ViewColumn; preserveFocus?: boolean },
		...args: SettingsWebviewShowingArgs
	): [boolean, Record<`context.${string}`, string | number | boolean | undefined> | undefined] {
		const anchor = args[0];
		if (anchor && typeof anchor === 'string') {
			// Every `gitlens.showSettingsPage[!<anchor>]` invocation passes through here — including
			// the base command's setting-key anchors (e.g. the status bar's "Blame Paused" tooltip) —
			// so intercepting a dropped-category anchor here (rather than in the per-anchor command
			// handlers in registration.ts) covers every entry point. Anchors that are setting keys
			// still resolve normally below via the app's `anchorToCategory` key fallback.
			const redirectQuery = droppedAnchorQueries[anchor];
			if (redirectQuery != null) {
				void openSettingsEditor(redirectQuery);
				return [false, undefined];
			}

			if (!loading && this.host.ready && this.host.visible) {
				this._onAnchorRequested.fire({ anchor: anchor });
			} else {
				this._pendingAnchor = anchor;
			}
		}

		return [true, undefined];
	}

	getRpcServices(buffer?: EventVisibilityBuffer, tracker?: SubscriptionTracker): SettingsServices {
		const shared = createSharedServices(this.container, this.host, buffer, tracker, context => {
			this._telemetryContext = context;
		});

		return proxyServices({
			...shared,

			walkthrough: new WalkthroughService(this.container, buffer, tracker),

			notifications: new NotificationsRpcService(this.container, this.host, buffer, tracker),

			settings: {
				// ── Events ──

				onAnchorRequested: createRpcEventSubscription<AnchorRequestedEvent>(
					buffer,
					'anchorRequested',
					'save-last',
					buffered => this._onAnchorRequested.event(buffered),
					undefined,
					tracker,
				),

				onConfigChanged: createRpcEventSubscription<SettingsConfigSnapshot>(
					buffer,
					'configChanged',
					'save-last',
					buffered => this._onDidChangeConfig.event(buffered),
					undefined,
					tracker,
				),

				// ── Initialization ──

				getInitialContext: () => Promise.resolve(this.getInitialContext()),

				// ── Mutations ──

				update: params => this.updateConfiguration(params),
				updateHiddenRefPatterns: (edits, scope) => this.updateHiddenRefPatterns(edits, scope),

				// ── Queries ──

				generateFormatPreview: params => this.generateFormatPreview(params),
			},
		} satisfies SettingsServices);
	}

	private getInitialContext(): SettingsInitialContext {
		const scopes: SettingsScope[] = [['user', l10n.t('User')]];
		if (workspace.workspaceFolders?.length) {
			scopes.push(['workspace', l10n.t('Workspace')]);
		}

		const anchor = this._pendingAnchor;
		this._pendingAnchor = undefined;

		return {
			...this.getConfigSnapshot(),
			version: this.container.version,
			scopes: scopes,
			anchor: anchor,
		};
	}

	private getConfigSnapshot(): SettingsConfigSnapshot {
		const hiddenRefPatterns = configuration.inspect('hiddenRefPatterns');
		return {
			// KEEP: raw config, without the container's modes mixed in
			config: configuration.getAll(true),
			customSettings: this.getCustomSettings(),
			hiddenRefPatterns: {
				defaultValue: hiddenRefPatterns?.defaultValue,
				globalValue: hiddenRefPatterns?.globalValue,
				workspaceValue: hiddenRefPatterns?.workspaceValue,
			},
		};
	}

	@sequentialize()
	private async updateHiddenRefPatterns(edits: HiddenRefPatternEdit[], scope: 'user' | 'workspace'): Promise<void> {
		const writes = getHiddenRefPatternWrites(
			configuration.inspect('hiddenRefPatterns') ?? {},
			edits,
			scope === 'workspace' ? 'workspace' : 'global',
		);
		for (const write of writes) {
			await configuration.update(
				'hiddenRefPatterns',
				write.value,
				write.target === 'workspace' ? ConfigurationTarget.Workspace : ConfigurationTarget.Global,
			);
		}
	}

	private async updateConfiguration(params: SettingsUpdateParams): Promise<void> {
		const target = params.scope === 'workspace' ? ConfigurationTarget.Workspace : ConfigurationTarget.Global;

		for (const key of Object.keys(params.changes) as (ConfigPath | CustomConfigPath)[]) {
			if (isCustomConfigKey(key)) {
				const value = params.changes[key];
				const customSetting = this.customSettings.get(key);
				if (customSetting != null && typeof value === 'boolean') {
					await customSetting.update(value);
				}

				continue;
			}

			let value = params.changes[key];
			assertsConfigKeyValue(key, value);

			const inspect = configuration.inspect(key)!;

			if (value != null) {
				if (params.scope === 'workspace') {
					if (value === inspect.workspaceValue) continue;
				} else {
					if (value === inspect.globalValue && value !== inspect.defaultValue) continue;

					if (value === inspect.defaultValue) {
						value = undefined;
					}
				}
			}

			await configuration.update(key, value, target);
		}

		for (const key of params.removes) {
			await configuration.update(key as ConfigPath, undefined, target);
		}
	}

	private async generateFormatPreview(params: GenerateFormatPreviewParams): Promise<GenerateFormatPreviewResult> {
		if (params.type === 'branch-name') {
			try {
				return {
					preview: createBranchNameFromIssue({ id: 'ABC-123', title: 'Update login flow' }, params.format),
					isError: false,
				};
			} catch (ex) {
				return formatPreviewError(ex);
			}
		}

		if (params.type === 'file') {
			return this.generateFileFormatPreview(params.format);
		}

		const commit = new GitCommit(
			// Must be absolute (and consistent with the file URIs below): markdown/HTML previews
			// resolve revision URIs against this base (`getRevisionUri`), which rejects a relative path
			'/code/eamodio/vscode-gitlens-demo',
			'fe26af408293cba5b4bfd77306e1ac9ff7ccaef8',
			new GitCommitIdentity(
				'Eric Amodio',
				'eamodio@gmail.com',
				new Date('2016-11-12T20:41:00.000Z'),
				undefined,
				true,
			),
			new GitCommitIdentity(
				'Eric Amodio',
				'eamodio@gmail.com',
				new Date('2020-11-01T06:57:21.000Z'),
				undefined,
				true,
			),
			params.type === 'commit-uncommitted' ? 'Uncommitted changes' : 'Supercharged',
			['3ac1d3f51d7cf5f438cc69f25f6740536ad80fef'],
			params.type === 'commit-uncommitted' ? 'Uncommitted changes' : 'Supercharged',
			{
				files: undefined,
				filtered: {
					files: [
						new GitFileChange(
							'/code/eamodio/vscode-gitlens-demo',
							'code.ts',
							GitFileIndexStatus.Modified,
							joinUriPath(fileUri('/code/eamodio/vscode-gitlens-demo'), 'code.ts'),
						),
					],
					pathspec: 'code.ts',
				},
			},
			undefined,
			[],
		);

		let includePullRequest = false;
		switch (params.key) {
			case configuration.name('currentLine.format'):
				includePullRequest = configuration.get('currentLine.pullRequests.enabled');
				break;
			case configuration.name('statusBar.format'):
				includePullRequest = configuration.get('statusBar.pullRequests.enabled');
				break;
		}

		let pr: PullRequest | undefined;
		if (includePullRequest) {
			pr = new PullRequest(
				{ id: 'github', name: 'GitHub', domain: 'github.com', icon: 'github' },
				{
					id: 'eamodio',
					name: 'Eric Amodio',
					avatarUrl: 'https://avatars1.githubusercontent.com/u/641685?s=32&v=4',
					url: 'https://github.com/eamodio',
				},
				'1',
				undefined,
				'Supercharged',
				'https://github.com/gitkraken/vscode-gitlens/pulls/1',
				{ owner: 'gitkraken', repo: 'vscode-gitlens' },
				'merged',
				new Date('Sat, 12 Nov 2016 19:41:00 GMT'),
				new Date('Sat, 12 Nov 2016 19:41:00 GMT'),
				undefined,
				new Date('Sat, 12 Nov 2016 20:41:00 GMT'),
			);
		}

		// Markdown-context previews (hover/tooltip formats) must use the async formatter — `${avatar}`
		// returns a Promise in markdown mode, and only `fromTemplateAsync` awaits promise-returning tokens.
		if (params.markdown) {
			try {
				return {
					preview: await CommitFormatter.fromTemplateAsync(
						params.format,
						commit,
						{ source: 'settings' },
						{
							dateFormat: configuration.get('defaultDateFormat'),
							pullRequest: pr,
							messageTruncateAtNewLine: true,
							outputFormat: 'markdown',
						},
					),
					isError: false,
				};
			} catch (ex) {
				return formatPreviewError(ex);
			}
		}

		try {
			return {
				preview: CommitFormatter.fromTemplate(params.format, commit, {
					dateFormat: configuration.get('defaultDateFormat'),
					pullRequest: pr,
					messageTruncateAtNewLine: true,
				}),
				isError: false,
			};
		} catch (ex) {
			return formatPreviewError(ex);
		}
	}

	private generateFileFormatPreview(format: string): GenerateFormatPreviewResult {
		const file = new GitFileChange(
			'~/code/eamodio/vscode-gitlens-demo',
			'src/app/code.ts',
			GitFileIndexStatus.Modified,
			joinUriPath(fileUri('/code/eamodio/vscode-gitlens-demo'), 'src/app/code.ts'),
			'src/app/old-code.ts',
			joinUriPath(fileUri('/code/eamodio/vscode-gitlens-demo'), 'src/app/old-code.ts'),
			undefined,
			{ additions: 3, deletions: 1, changes: 4 },
		);

		try {
			// `relativePath` intentionally omitted — represents flat/list tree mode (the
			// default production callers use), so `${directory}`/`${path}` render the
			// file's full relative path rather than collapsing to empty (passing the
			// file's own path as `relativePath` would do, since it's the base ${directory}
			// and ${path} are computed against)
			return { preview: StatusFileFormatter.fromTemplate(format, file), isError: false };
		} catch (ex) {
			return formatPreviewError(ex);
		}
	}

	private onAnyConfigurationChanged(e: ConfigurationChangeEvent) {
		if (!configuration.changedAny(e, extensionPrefix)) {
			const notify = configuration.changedAny<CustomSetting['name']>(e, [
				...map(this.customSettings.values(), s => s.name),
			]);
			if (!notify) return;
		}

		this._onDidChangeConfig.fire(this.getConfigSnapshot());
	}

	private _customSettings: Map<CustomConfigPath, CustomSetting> | undefined;
	private get customSettings() {
		this._customSettings ??= new Map<CustomConfigPath, CustomSetting>([
			[
				'rebaseEditor.enabled',
				{
					name: 'workbench.editorAssociations',
					enabled: () => this.container.rebaseEditor.enabled,
					update: enabled => this.container.rebaseEditor.setEnabled(enabled),
				},
			],
			[
				'currentLine.useUncommittedChangesFormat',
				{
					name: 'currentLine.uncommittedChangesFormat',
					enabled: () => configuration.get('currentLine.uncommittedChangesFormat') != null,
					update: async enabled =>
						configuration.updateEffective(
							'currentLine.uncommittedChangesFormat',
							// oxlint-disable-next-line no-template-curly-in-string
							enabled ? '\u270F\ufe0f ${ago}' : null,
						),
				},
			],
		]);
		return this._customSettings;
	}

	private getCustomSettings(): Record<string, boolean> {
		const customSettings: Record<string, boolean> = Object.create(null);
		for (const [key, setting] of this.customSettings) {
			customSettings[key] = setting.enabled();
		}
		return customSettings;
	}
}

interface CustomSetting {
	name: ConfigPath | CoreConfigPath;
	enabled: () => boolean;
	update: (enabled: boolean) => Promise<void>;
}

/** Turns a format-render failure into a message the editor surfaces. */
function formatPreviewError(ex: unknown): GenerateFormatPreviewResult {
	const message = getPresentableErrorMessage(ex);
	return {
		preview: message ? l10n.t('Invalid format: {message}', { message: message }) : l10n.t('Invalid format'),
		isError: true,
	};
}
