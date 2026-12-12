import type { ConfigurationChangeEvent, Disposable, Event, ExtensionContext } from 'vscode';
import { EventEmitter, ExtensionMode } from 'vscode';
import { IpcService } from '@env/ipc/ipcService.js';
import type { BranchCleanupService, ClaudeLiveListingGuard, GkCliService, GkMcpService } from '@env/providers.js';
import {
	getAgentSessionProviders,
	getBranchCleanupService,
	getClaudeLiveListingGuard,
	getGkCliService,
	getGkMcpService,
	getSharedGKStorageLocationProvider,
	getSupportedRepositoryLocationProvider,
	getSupportedWorkspacesStorageProvider,
	setTelemetryService,
} from '@env/providers.js';
import { createExtensionIntegrationManager } from '@gitlens/integrations/extensionManager.js';
import type { IntegrationManager } from '@gitlens/integrations/index.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import { memoize } from '@gitlens/utils/decorators/memoize.js';
import { once } from '@gitlens/utils/event.js';
import { Logger } from '@gitlens/utils/logger.js';
import { AgentService } from './agents/agentService.js';
import { AgentStatusService } from './agents/agentStatusService.js';
import { FileAnnotationController } from './annotations/fileAnnotationController.js';
import { LineAnnotationController } from './annotations/lineAnnotationController.js';
import { ActionRunners } from './api/actionRunners.js';
import { AutolinksProvider } from './autolinks/autolinksProvider.js';
import { setDefaultGravatarsStyle } from './avatars.js';
import { CacheProvider } from './cache.js';
import { GitCodeLensController } from './codelens/codeLensController.js';
import type { ToggleFileAnnotationCommandArgs } from './commands/toggleFileAnnotations.js';
import type { DateSource, DateStyle, Mode } from './config.js';
import type { GlCommands } from './constants.commands.js';
import { extensionPrefix } from './constants.js';
import { MarkdownContentProvider } from './documents/markdown.js';
import { EventBus } from './eventBus.js';
import type { FeatureFlagService } from './featureFlags/featureFlagService.js';
import { ConfigCatFeatureFlagService } from './featureFlags/featureFlagService.js';
import { GitFileSystemProvider } from './git/fsProvider.js';
import { GitHealthService } from './git/gitHealthService.js';
import { GitOperationOriginTracker } from './git/gitOperationOriginTracker.js';
import { GitProviderService } from './git/gitProviderService.js';
import type { RepositoryLocationProvider } from './git/location/repositorylocationProvider.js';
import { registerPublishListener } from './git/publishListener.js';
import { LineHoverController } from './hovers/lineHoverController.js';
import { OnboardingService } from './onboarding/onboardingService.js';
import { UsageTracker } from './onboarding/usageTracker.js';
import { WalkthroughStateProvider } from './onboarding/walkthroughStateProvider.js';
import { RemoteSetupAgentChannels } from './plus/agents/remoteSetupAgent.js';
import { AIProviderService } from './plus/ai/aiProviderService.js';
import { AutoRebaseService } from './plus/coretools/conflict/autoRebaseService.js';
import { StackRebaseService } from './plus/coretools/conflict/stackRebaseService.js';
import { DraftService } from './plus/drafts/draftsService.js';
import { AccountAuthenticationProvider } from './plus/gk/authenticationProvider.js';
import { FeedbackService } from './plus/gk/feedbackService.js';
import { OrganizationService } from './plus/gk/organizationService.js';
import { ProductConfigProvider } from './plus/gk/productConfigProvider.js';
import { ServerConnection } from './plus/gk/serverConnection.js';
import { SubscriptionService } from './plus/gk/subscriptionService.js';
import { UrlsProvider } from './plus/gk/urlsProvider.js';
import { GraphFollowController } from './plus/graph/follow.js';
import { GraphStatusBarController } from './plus/graph/statusbar.js';
import { createIntegrationServiceContext } from './plus/integrations/host/context.js';
import { KeplerService } from './plus/kepler/keplerService.js';
import { EnrichmentService } from './plus/launchpad/enrichmentService.js';
import { LaunchpadIndicator } from './plus/launchpad/launchpadIndicator.js';
import { LaunchpadProvider } from './plus/launchpad/launchpadProvider.js';
import { NotificationsController } from './plus/notifications/notificationsController.js';
import { RepositoryIdentityService } from './plus/repos/repositoryIdentityService.js';
import type { SharedGkStorageLocationProvider } from './plus/repos/sharedGkStorageLocationProvider.js';
import { WorkspacesApi } from './plus/workspaces/workspacesApi.js';
import { scheduleAddMissingCurrentWorkspaceRepos, WorkspacesService } from './plus/workspaces/workspacesService.js';
import { StatusBarController } from './statusbar/statusBarController.js';
import { executeCommand } from './system/-webview/command.js';
import { configuration } from './system/-webview/configuration.js';
import { getContext, onDidChangeContext, setContext } from './system/-webview/context.js';
import { Keyboard } from './system/-webview/keyboard.js';
import type { Storage } from './system/-webview/storage.js';
import { ResourceUsageRegistry } from './system/resourceUsage.js';
import { AIFeedbackProvider } from './telemetry/aiFeedbackProvider.js';
import { TelemetryService } from './telemetry/telemetry.js';
import { GitTerminalLinkProvider } from './terminal/linkProvider.js';
import { GitDocumentTracker } from './trackers/documentTracker.js';
import { LineTracker } from './trackers/lineTracker.js';
import { TreemapAggregatorService } from './treemap/treemapAggregatorService.js';
import { DeepLinkService } from './uris/deepLinks/deepLinkService.js';
import { UriService } from './uris/uriService.js';
import { ViewFileDecorationProvider } from './views/viewDecorationProvider.js';
import { Views } from './views/views.js';
import { VirtualFileSystemService } from './virtual/virtualFileSystemService.js';
import { VslsController } from './vsls/vsls.js';
import { registerAllowedSignersWebviewPanel } from './webviews/allowedSigners/registration.js';
import { registerGraphWebviewCommands, registerGraphWebviewPanel } from './webviews/plus/graph/registration.js';
import { registerPatchDetailsWebviewPanel } from './webviews/plus/patchDetails/registration.js';
import {
	registerTimelineWebviewCommands,
	registerTimelineWebviewPanel,
} from './webviews/plus/timeline/registration.js';
import { RebaseEditorProvider } from './webviews/rebase/rebaseEditor.js';
import { registerSettingsWebviewCommands, registerSettingsWebviewPanel } from './webviews/settings/registration.js';
import { WebviewCommandRegistrar } from './webviews/webviewCommandRegistrar.js';
import { WebviewsController } from './webviews/webviewsController.js';
import { registerWelcomeWebviewPanel } from './webviews/welcome/registration.js';
import { WorktreeTaskService } from './worktrees/worktreeTaskService.js';

export type Environment = 'dev' | 'staging' | 'production';

export class Container {
	static #instance: Container | undefined;
	static #proxy = new Proxy<Container>({} as Container, {
		get: function (_target, prop) {
			// In case anyone has cached this instance
			if (Container.#instance != null) return Container.#instance[prop as keyof Container];

			// Allow access to config before we are initialized
			if (prop === 'config') return configuration.getAll();

			// debugger;
			throw new Error('Container is not initialized');
		},
	});

	static create(
		context: ExtensionContext,
		storage: Storage,
		prerelease: boolean,
		version: string,
		previousVersion: string | undefined,
	): Container {
		if (Container.#instance != null) throw new Error('Container is already initialized');

		Container.#instance = new Container(context, storage, prerelease, version, previousVersion);
		return Container.#instance;
	}

	static get instance(): Container {
		return Container.#instance ?? Container.#proxy;
	}

	private _onReady: EventEmitter<void> = new EventEmitter<void>();
	get onReady(): Event<void> {
		if (this._ready) {
			const emitter = new EventEmitter<void>();
			setTimeout(() => emitter.fire(), 0);
			return emitter.event;
		}

		return this._onReady.event;
	}

	toLoggable(): string {
		return '<container>';
	}

	readonly BranchDateFormatting = {
		dateFormat: undefined! as string | null,
		dateStyle: undefined! as DateStyle,

		reset: (): void => {
			this.BranchDateFormatting.dateFormat = configuration.get('defaultDateFormat');
			this.BranchDateFormatting.dateStyle = configuration.get('defaultDateStyle');
		},
	};

	readonly CommitDateFormatting = {
		dateFormat: null as string | null,
		dateSource: 'authored' as DateSource,
		dateStyle: 'relative' as DateStyle,

		reset: (): void => {
			this.CommitDateFormatting.dateFormat = configuration.get('defaultDateFormat');
			this.CommitDateFormatting.dateSource = configuration.get('defaultDateSource');
			this.CommitDateFormatting.dateStyle = configuration.get('defaultDateStyle');
		},
	};

	readonly CommitShaFormatting = {
		length: 7,

		reset: (): void => {
			// Don't allow shas to be shortened to less than 5 characters
			this.CommitShaFormatting.length = Math.max(5, configuration.get('advanced.abbreviatedShaLength'));
		},
	};

	readonly PullRequestDateFormatting = {
		dateFormat: null as string | null,
		dateStyle: 'relative',

		reset: (): void => {
			this.PullRequestDateFormatting.dateFormat = configuration.get('defaultDateFormat');
			this.PullRequestDateFormatting.dateStyle = configuration.get('defaultDateStyle');
		},
	};

	readonly TagDateFormatting = {
		dateFormat: null as string | null,
		dateStyle: 'relative',

		reset: (): void => {
			this.TagDateFormatting.dateFormat = configuration.get('defaultDateFormat');
			this.TagDateFormatting.dateStyle = configuration.get('defaultDateStyle');
		},
	};

	private _agentService: AgentService | undefined;

	get agents(): AgentService {
		return (this._agentService ??= new AgentService());
	}

	private _worktreeTaskService: WorktreeTaskService | undefined;

	get worktreeTasks(): WorktreeTaskService {
		return (this._worktreeTaskService ??= new WorktreeTaskService());
	}

	private readonly _gkCliService: GkCliService | undefined;

	/** The GitKraken CLI service — owns binary install/update/version, IPC publish, authentication.
	 *  Returns `undefined` on browser builds (CLI is Node-only). */
	get gkCli(): GkCliService | undefined {
		return this._gkCliService;
	}

	private readonly _gkMcpService: GkMcpService | undefined;

	/** The GitKraken MCP service — owns MCP host registration + user-facing setup flows.
	 *  Returns `undefined` on browser builds (MCP is Node-only). */
	get gkMcp(): GkMcpService | undefined {
		return this._gkMcpService;
	}

	private readonly _claudeLiveListingGuard: ClaudeLiveListingGuard | undefined;

	get claudeLiveListing(): ClaudeLiveListingGuard | undefined {
		return this._claudeLiveListingGuard;
	}

	private _agentStatusService: AgentStatusService | undefined;

	get agentStatus(): AgentStatusService | undefined {
		return this._agentStatusService;
	}

	private readonly _onDidChangeAgentStatus = new EventEmitter<void>();
	get onDidChangeAgentStatus(): Event<void> {
		return this._onDidChangeAgentStatus.event;
	}
	private readonly _connection: ServerConnection;
	private _disposables: Disposable[];
	private _terminalLinks: GitTerminalLinkProvider | undefined;
	private _launchpadIndicator: LaunchpadIndicator | undefined;

	private constructor(
		context: ExtensionContext,
		storage: Storage,
		prerelease: boolean,
		version: string,
		previousVersion: string | undefined,
	) {
		this._context = context;
		this._prerelease = prerelease;
		this._version = version;
		this._previousVersion = previousVersion;
		this.ensureModeApplied();

		this._disposables = [
			configuration,
			(this._storage = storage),
			(this._resourceUsage = new ResourceUsageRegistry()),
			(this._onboarding = new OnboardingService(storage, version)),
			(this._telemetry = new TelemetryService(this)),
			(this._usage = new UsageTracker(this, storage)),
			configuration.onDidChangeAny(this.onAnyConfigurationChanged, this),
		];
		setTelemetryService(this._telemetry);

		this._urls = new UrlsProvider(this.env);
		this._disposables.push((this._connection = new ServerConnection(this, this._urls)));

		this._disposables.push(
			(this._accountAuthentication = new AccountAuthenticationProvider(this, this._connection)),
		);
		this._disposables.push((this._uri = new UriService(this)));
		this._disposables.push((this._subscription = new SubscriptionService(this, this._connection, previousVersion)));
		this._disposables.push((this._walkthrough = new WalkthroughStateProvider(this)));
		this._disposables.push((this._organizations = new OrganizationService(this, this._connection)));
		this._disposables.push((this._kepler = new KeplerService(this)));

		this._disposables.push((this._eventBus = new EventBus()));
		this._disposables.push((this._ipc = new IpcService(this)));
		this._disposables.push(
			(this._git = new GitProviderService(this)),
			this._resourceUsage.register('git', () => this._git.getResourceUsage()),
		);
		this._disposables.push(new GitFileSystemProvider(this));
		this._disposables.push((this._virtualFs = new VirtualFileSystemService(this)));

		this._disposables.push((this._deepLinks = new DeepLinkService(this)));

		this._disposables.push((this._actionRunners = new ActionRunners(this)));
		this._disposables.push(registerPublishListener(this));
		this._disposables.push(
			(this._documentTracker = new GitDocumentTracker(this)),
			this._resourceUsage.register('documentTracker', () => this._documentTracker.getResourceUsage()),
		);
		this._disposables.push(
			(this._lineTracker = new LineTracker(this, this._documentTracker)),
			this._resourceUsage.register('lineTracker', () => this._lineTracker.getResourceUsage()),
		);
		this._disposables.push((this._keyboard = new Keyboard()));
		this._disposables.push((this._vsls = new VslsController(this)));
		this._disposables.push((this._launchpadProvider = new LaunchpadProvider(this)));
		this._disposables.push((this._markdownProvider = new MarkdownContentProvider(this)));

		this._disposables.push((this._fileAnnotationController = new FileAnnotationController(this)));
		this._disposables.push((this._lineAnnotationController = new LineAnnotationController(this)));
		this._disposables.push((this._lineHoverController = new LineHoverController(this)));
		this._disposables.push((this._statusBarController = new StatusBarController(this)));
		this._disposables.push((this._codeLensController = new GitCodeLensController(this)));

		const webviewCommandRegistrar = new WebviewCommandRegistrar();
		this._disposables.push(webviewCommandRegistrar);

		const webviews = new WebviewsController(this, webviewCommandRegistrar);
		this._disposables.push(webviews);
		this._disposables.push((this._views = new Views(this, webviews)));

		const graphPanels = registerGraphWebviewPanel(webviews);
		this._disposables.push(graphPanels);
		this._disposables.push(registerGraphWebviewCommands(this, graphPanels));
		this._disposables.push(new GraphStatusBarController(this));
		this._disposables.push(new GraphFollowController(this, graphPanels));

		const timelinePanels = registerTimelineWebviewPanel(webviews);
		this._disposables.push(timelinePanels);
		this._disposables.push(registerTimelineWebviewCommands(this, timelinePanels));

		this._disposables.push((this._rebaseEditor = new RebaseEditorProvider(this, webviewCommandRegistrar)));

		const settingsPanels = registerSettingsWebviewPanel(webviews);
		this._disposables.push(settingsPanels);
		this._disposables.push(registerSettingsWebviewCommands(settingsPanels));

		this._disposables.push(registerWelcomeWebviewPanel(webviews));

		this._disposables.push(registerAllowedSignersWebviewPanel(webviews));

		this._disposables.push(new ViewFileDecorationProvider());

		const patchDetailsPanels = registerPatchDetailsWebviewPanel(webviews);
		this._disposables.push(patchDetailsPanels);

		if (configuration.get('launchpad.indicator.enabled')) {
			this._disposables.push((this._launchpadIndicator = new LaunchpadIndicator(this, this._launchpadProvider)));
		}

		// Notifications poll in the background (when enabled), so start them without waiting on a webview to ask
		this._disposables.push(
			once(this.onReady)(() => {
				this.ensureNotifications();
			}),
		);

		this._claudeLiveListingGuard = getClaudeLiveListingGuard(this);
		this._disposables.push(this._onDidChangeAgentStatus, {
			dispose: () => this._agentStatusService?.dispose(),
		});
		this.updateAiStatus();

		if (configuration.get('terminalLinks.enabled')) {
			this._disposables.push((this._terminalLinks = new GitTerminalLinkProvider(this)));
		}

		// Both are Node-only (undefined on browser builds); the MCP service takes the CLI service as a
		// dependency so it can wire its install/IPC listeners at construction.
		this._gkCliService = getGkCliService(this);
		if (this._gkCliService != null) {
			this._disposables.push(this._gkCliService);
			this._gkMcpService = getGkMcpService(this, this._gkCliService);
			if (this._gkMcpService != null) {
				this._disposables.push(this._gkMcpService);
			}
		}

		this._disposables.push(
			configuration.onDidChange(e => {
				if (configuration.changed(e, 'terminalLinks.enabled')) {
					this._terminalLinks?.dispose();
					this._terminalLinks = undefined;
					if (configuration.get('terminalLinks.enabled')) {
						this._disposables.push((this._terminalLinks = new GitTerminalLinkProvider(this)));
					}
				}

				if (configuration.changed(e, 'launchpad.indicator.enabled')) {
					this._launchpadIndicator?.dispose();
					this._launchpadIndicator = undefined;

					this.telemetry.sendEvent('launchpad/indicator/hidden');

					if (configuration.get('launchpad.indicator.enabled')) {
						this._disposables.push(
							(this._launchpadIndicator = new LaunchpadIndicator(this, this._launchpadProvider)),
						);
					}
				}

				if (configuration.changed(e, 'ai.enabled')) {
					this.updateAiStatus();
				}
			}),
			onDidChangeContext(key => {
				if (key === 'gitlens:gk:organization:ai:enabled') {
					this.updateAiStatus();
				}
			}),
		);

		context.subscriptions.push({
			dispose: () => this._disposables.reverse().forEach(d => void d?.dispose()),
		});

		scheduleAddMissingCurrentWorkspaceRepos(this);
	}

	deactivate(): void {
		this._deactivating = true;
	}

	private _deactivating: boolean = false;
	get deactivating(): boolean {
		return this._deactivating;
	}

	private _ready: boolean = false;
	private _readyAt: number | undefined;
	/** Timestamp (ms since epoch) when the container transitioned to ready, or `undefined` if not yet ready. */
	get readyAt(): number | undefined {
		return this._readyAt;
	}

	async ready(): Promise<void> {
		if (this._ready) throw new Error('Container is already ready');

		this._ready = true;
		this._readyAt = Date.now();
		try {
			await this.registerGitProviders();
		} catch (ex) {
			// Don't let a provider registration failure abort activation — better degraded than dead
			Logger.error(ex, 'Failed to register Git providers');
		}
		queueMicrotask(() => this._onReady.fire());
	}

	@debug()
	private async registerGitProviders(): Promise<void> {
		await this._git.registerProviders();
	}

	private updateAiStatus(): void {
		// Visibility gate: require a CONFIRMED org state so AI/agent commands don't flash on before org
		// settings load. `ai.orgEnabled` stays fail-open (defaults true) for runtime feature-access checks.
		const allowed = this.ai.enabled && getContext('gitlens:gk:organization:ai:enabled') === true;
		void setContext('gitlens:ai:allowed', allowed);

		const providers = allowed ? getAgentSessionProviders(this) : [];
		const canEnable = allowed && providers.length > 0;

		void setContext('gitlens:agents:enabled', canEnable);

		if (canEnable && this._agentStatusService == null) {
			this._agentStatusService = new AgentStatusService(this, providers);
			this._onDidChangeAgentStatus.fire();
		} else if (!canEnable && this._agentStatusService != null) {
			this._agentStatusService.dispose();
			this._agentStatusService = undefined;
			this._onDidChangeAgentStatus.fire();
		}
	}

	private onAnyConfigurationChanged(e: ConfigurationChangeEvent) {
		if (!configuration.changedAny(e, extensionPrefix)) return;

		this._mode = undefined;

		if (configuration.changed(e, 'defaultGravatarsStyle')) {
			setDefaultGravatarsStyle(configuration.get('defaultGravatarsStyle'));
		}

		if (configuration.changed(e, 'mode')) {
			this.ensureModeApplied();
		}
	}

	private _accountAuthentication: AccountAuthenticationProvider;
	get accountAuthentication(): AccountAuthenticationProvider {
		return this._accountAuthentication;
	}

	private readonly _actionRunners: ActionRunners;
	get actionRunners(): ActionRunners {
		return this._actionRunners;
	}

	private _ai: AIProviderService | undefined;
	get ai(): AIProviderService {
		if (this._ai == null) {
			this._disposables.push((this._ai = new AIProviderService(this, this._connection)));
		}
		return this._ai;
	}

	private _aiFeedback: AIFeedbackProvider | undefined;
	get aiFeedback(): AIFeedbackProvider {
		if (this._aiFeedback == null) {
			this._disposables.push((this._aiFeedback = new AIFeedbackProvider()));
		}
		return this._aiFeedback;
	}

	private _autolinks: AutolinksProvider | undefined;
	get autolinks(): AutolinksProvider {
		if (this._autolinks == null) {
			const autolinks = (this._autolinks = new AutolinksProvider(this));
			this._disposables.push(
				autolinks,
				this._resourceUsage.register('autolinks', () => autolinks.getResourceUsage()),
			);
		}

		return this._autolinks;
	}

	private _cache: CacheProvider | undefined;
	get cache(): CacheProvider {
		if (this._cache == null) {
			const cache = (this._cache = new CacheProvider(this));
			this._disposables.push(
				cache,
				this._resourceUsage.register('cache', () => cache.getResourceUsage()),
			);
		}

		return this._cache;
	}

	private _featureFlags: FeatureFlagService | undefined;
	get featureFlags(): FeatureFlagService {
		if (this._featureFlags == null) {
			this._disposables.push((this._featureFlags = new ConfigCatFeatureFlagService(this)));
		}
		return this._featureFlags;
	}
	private _drafts: DraftService | undefined;
	get drafts(): DraftService {
		if (this._drafts == null) {
			this._disposables.push((this._drafts = new DraftService(this, this._connection)));
		}
		return this._drafts;
	}

	private _autoRebase: AutoRebaseService | undefined;
	get autoRebase(): AutoRebaseService {
		if (this._autoRebase == null) {
			this._disposables.push((this._autoRebase = new AutoRebaseService(this)));
		}
		return this._autoRebase;
	}

	private _stackRebase: StackRebaseService | undefined;
	get stackRebase(): StackRebaseService {
		if (this._stackRebase == null) {
			this._disposables.push((this._stackRebase = new StackRebaseService(this)));
		}
		return this._stackRebase;
	}

	private _operationOrigins: GitOperationOriginTracker | undefined;
	get operationOrigins(): GitOperationOriginTracker {
		if (this._operationOrigins == null) {
			this._disposables.push((this._operationOrigins = new GitOperationOriginTracker(this)));
		}
		return this._operationOrigins;
	}

	private readonly _codeLensController: GitCodeLensController;
	get codeLens(): GitCodeLensController {
		return this._codeLensController;
	}

	private readonly _context: ExtensionContext;
	get context(): ExtensionContext {
		return this._context;
	}

	@memoize()
	get debugging(): boolean {
		return this._context.extensionMode === ExtensionMode.Development;
	}

	private readonly _deepLinks: DeepLinkService;
	get deepLinks(): DeepLinkService {
		return this._deepLinks;
	}

	private readonly _documentTracker: GitDocumentTracker;
	get documentTracker(): GitDocumentTracker {
		return this._documentTracker;
	}

	private _enrichments: EnrichmentService | undefined;
	get enrichments(): EnrichmentService {
		if (this._enrichments == null) {
			this._disposables.push((this._enrichments = new EnrichmentService(this, this._connection)));
		}

		return this._enrichments;
	}

	private _feedback: FeedbackService | undefined;
	get feedback(): FeedbackService {
		if (this._feedback == null) {
			this._disposables.push((this._feedback = new FeedbackService(this, this._connection)));
		}

		return this._feedback;
	}

	@memoize()
	get env(): Environment {
		if (this.prereleaseOrDebugging) {
			const env = configuration.getAny('gitkraken.env');
			if (env === 'dev') return 'dev';
			if (env === 'staging') return 'staging';
		}

		return 'production';
	}

	private readonly _eventBus: EventBus;
	get events(): EventBus {
		return this._eventBus;
	}

	private readonly _ipc: IpcService;
	get ipc(): IpcService {
		return this._ipc;
	}

	get extensionMode(): ExtensionMode {
		return this._context.extensionMode;
	}

	private readonly _fileAnnotationController: FileAnnotationController;
	get fileAnnotations(): FileAnnotationController {
		return this._fileAnnotationController;
	}

	private readonly _launchpadProvider: LaunchpadProvider;
	get launchpad(): LaunchpadProvider {
		return this._launchpadProvider;
	}

	private readonly _markdownProvider: MarkdownContentProvider;
	get markdown(): MarkdownContentProvider {
		return this._markdownProvider;
	}

	private readonly _virtualFs: VirtualFileSystemService;
	get virtualFs(): VirtualFileSystemService {
		return this._virtualFs;
	}

	private readonly _git: GitProviderService;
	get git(): GitProviderService {
		return this._git;
	}

	@memoize()
	get id(): string {
		return this._context.extension.id;
	}

	// Single host context shared by every integrations consumer (the manager, the cloud service, and
	// the provider-API getters). Unlike git's stateless context, this one eagerly registers VS Code
	// listeners + emitters, so building one per getter (6×) leaked redundant subscriptions.
	private _integrationContext: ReturnType<typeof createIntegrationServiceContext> | undefined;
	private get integrationContext(): ReturnType<typeof createIntegrationServiceContext> {
		if (this._integrationContext == null) {
			this._disposables.push(
				(this._integrationContext = createIntegrationServiceContext(this, this._connection)),
			);
		}
		return this._integrationContext;
	}

	private _integrations: IntegrationManager | undefined;
	get integrations(): IntegrationManager {
		if (this._integrations == null) {
			this._disposables.push((this._integrations = createExtensionIntegrationManager(this.integrationContext)));
		}
		return this._integrations;
	}

	private readonly _kepler: KeplerService;
	get kepler(): KeplerService {
		return this._kepler;
	}

	private readonly _keyboard: Keyboard;
	get keyboard(): Keyboard {
		return this._keyboard;
	}

	private readonly _lineAnnotationController: LineAnnotationController;
	get lineAnnotations(): LineAnnotationController {
		return this._lineAnnotationController;
	}

	private readonly _lineHoverController: LineHoverController;
	get lineHovers(): LineHoverController {
		return this._lineHoverController;
	}

	private readonly _lineTracker: LineTracker;
	get lineTracker(): LineTracker {
		return this._lineTracker;
	}

	private readonly _resourceUsage: ResourceUsageRegistry;
	get resourceUsage(): ResourceUsageRegistry {
		return this._resourceUsage;
	}

	private _mode: Mode | undefined;
	get mode(): Mode | undefined {
		this._mode ??= configuration.get('modes')?.[configuration.get('mode.active')];
		return this._mode;
	}

	private _notifications: NotificationsController | undefined;
	get notifications(): NotificationsController {
		return this.ensureNotifications();
	}

	private ensureNotifications(): NotificationsController {
		if (this._notifications == null) {
			this._disposables.push((this._notifications = new NotificationsController(this, this._connection)));
		}
		return this._notifications;
	}

	private _organizations: OrganizationService;
	get organizations(): OrganizationService {
		return this._organizations;
	}

	private readonly _prerelease;
	get prerelease(): boolean {
		return this._prerelease;
	}

	@memoize()
	get prereleaseOrDebugging(): boolean {
		return this._prerelease || this.debugging;
	}

	private _productConfig: ProductConfigProvider | undefined;
	get productConfig(): ProductConfigProvider {
		this._productConfig ??= new ProductConfigProvider(this, this._connection);
		return this._productConfig;
	}

	private readonly _rebaseEditor: RebaseEditorProvider;
	get rebaseEditor(): RebaseEditorProvider {
		return this._rebaseEditor;
	}

	private _remoteSetupAgents: RemoteSetupAgentChannels | undefined;
	get remoteSetupAgents(): RemoteSetupAgentChannels {
		if (this._remoteSetupAgents == null) {
			this._disposables.push((this._remoteSetupAgents = new RemoteSetupAgentChannels(this)));
		}
		return this._remoteSetupAgents;
	}

	private _repositoryIdentity: RepositoryIdentityService | undefined;
	get repositoryIdentity(): RepositoryIdentityService {
		if (this._repositoryIdentity == null) {
			this._disposables.push(
				(this._repositoryIdentity = new RepositoryIdentityService(this, this.repositoryLocator)),
			);
		}
		return this._repositoryIdentity;
	}

	private _repositoryLocator: RepositoryLocationProvider | null | undefined;
	get repositoryLocator(): RepositoryLocationProvider | undefined {
		if (this._repositoryLocator === undefined) {
			this._repositoryLocator = getSupportedRepositoryLocationProvider(this, this.sharedGkStorage!) ?? null;
			if (this._repositoryLocator != null) {
				this._disposables.push(this._repositoryLocator);
			}
		}
		return this._repositoryLocator ?? undefined;
	}

	private _sharedGkStorage: SharedGkStorageLocationProvider | null | undefined;
	private get sharedGkStorage(): SharedGkStorageLocationProvider | undefined {
		if (this._sharedGkStorage === undefined) {
			this._sharedGkStorage = getSharedGKStorageLocationProvider(this) ?? null;
		}
		return this._sharedGkStorage ?? undefined;
	}

	private readonly _statusBarController: StatusBarController;
	get statusBar(): StatusBarController {
		return this._statusBarController;
	}

	private readonly _storage: Storage;
	get storage(): Storage {
		return this._storage;
	}

	private readonly _onboarding: OnboardingService;
	get onboarding(): OnboardingService {
		return this._onboarding;
	}

	private _subscription: SubscriptionService;
	get subscription(): SubscriptionService {
		return this._subscription;
	}

	private readonly _telemetry: TelemetryService;
	get telemetry(): TelemetryService {
		return this._telemetry;
	}

	private _branchCleanup: BranchCleanupService | undefined;
	get branchCleanup(): BranchCleanupService | undefined {
		if (this._branchCleanup == null) {
			this._branchCleanup = getBranchCleanupService(this);
			if (this._branchCleanup != null) {
				this._disposables.push(this._branchCleanup);
			}
		}
		return this._branchCleanup;
	}

	private _gitHealth: GitHealthService | undefined;
	get gitHealth(): GitHealthService {
		if (this._gitHealth == null) {
			const gitHealth = (this._gitHealth = new GitHealthService(this));
			this._disposables.push(
				gitHealth,
				this._resourceUsage.register('gitHealth', () => gitHealth.getResourceUsage()),
			);
		}
		return this._gitHealth;
	}

	private _treemapAggregator: TreemapAggregatorService | undefined;
	get treemapAggregator(): TreemapAggregatorService {
		if (this._treemapAggregator == null) {
			this._disposables.push((this._treemapAggregator = new TreemapAggregatorService(this)));
		}
		return this._treemapAggregator;
	}

	private readonly _uri: UriService;
	get uri(): UriService {
		return this._uri;
	}

	private readonly _urls: UrlsProvider;
	get urls(): UrlsProvider {
		return this._urls;
	}

	private readonly _usage: UsageTracker;
	get usage(): UsageTracker {
		return this._usage;
	}

	/** Shared `GitLens/<version> (...)` User-Agent for outbound HTTP, sourced from the GK server connection. */
	get userAgent(): string {
		return this._connection.userAgent;
	}

	private readonly _walkthrough: WalkthroughStateProvider;
	get walkthrough(): WalkthroughStateProvider {
		return this._walkthrough;
	}

	private readonly _version: string;
	get version(): string {
		return this._version;
	}

	private readonly _previousVersion: string | undefined;
	get previousVersion(): string | undefined {
		return this._previousVersion;
	}

	private readonly _views: Views;
	get views(): Views {
		return this._views;
	}

	private readonly _vsls: VslsController;
	get vsls(): VslsController {
		return this._vsls;
	}

	private _workspaces: WorkspacesService | undefined;
	get workspaces(): WorkspacesService {
		if (this._workspaces == null) {
			this._disposables.push(
				(this._workspaces = new WorkspacesService(
					this,
					new WorkspacesApi(this, this._connection),
					getSupportedWorkspacesStorageProvider(this, this.sharedGkStorage!),
					this.repositoryLocator,
				)),
			);
		}
		return this._workspaces;
	}

	private ensureModeApplied() {
		const mode = this.mode;
		if (mode == null) {
			configuration.clearOverrides();

			return;
		}

		if (mode.annotations != null) {
			let command: GlCommands | undefined;
			switch (mode.annotations) {
				case 'blame':
					command = 'gitlens.toggleFileBlame:mode';
					break;
				case 'changes':
					command = 'gitlens.toggleFileChanges:mode';
					break;
				case 'heatmap':
					command = 'gitlens.toggleFileHeatmap:mode';
					break;
			}

			if (command != null) {
				const commandArgs: ToggleFileAnnotationCommandArgs = { type: mode.annotations, on: true };
				// Make sure to delay the execution by a bit so that the configuration changes get propagated first
				setTimeout(executeCommand, 50, command, commandArgs);
			}
		}

		// Apply any required configuration overrides
		configuration.applyOverrides({
			get: (section, value) => {
				if (mode.annotations != null) {
					if (configuration.matches(`${mode.annotations}.toggleMode`, section, value)) {
						value = 'window' as typeof value;
						return value;
					}

					if (configuration.matches(mode.annotations, section, value)) {
						value.toggleMode = 'window';
						return value;
					}
				}

				for (const key of ['codeLens', 'currentLine', 'hovers', 'statusBar'] as const) {
					if (mode[key] != null) {
						if (configuration.matches(`${key}.enabled`, section, value)) {
							value = mode[key] as NonNullable<typeof value>;
							return value;
						} else if (configuration.matches(key, section, value)) {
							value.enabled = mode[key]!;
							return value;
						}
					}
				}

				return value;
			},
			getAll: cfg => {
				if (mode.annotations != null) {
					cfg[mode.annotations].toggleMode = 'window';
				}

				if (mode.codeLens != null) {
					cfg.codeLens.enabled = mode.codeLens;
				}

				if (mode.currentLine != null) {
					cfg.currentLine.enabled = mode.currentLine;
				}

				if (mode.hovers != null) {
					cfg.hovers.enabled = mode.hovers;
				}

				if (mode.statusBar != null) {
					cfg.statusBar.enabled = mode.statusBar;
				}

				return cfg;
			},
			onDidChange: e => {
				// When the mode or modes change, we will simulate that all the affected configuration also changed
				if (!configuration.changed(e, ['mode', 'modes'])) return e;

				const originalAffectsConfiguration = e.affectsConfiguration;
				return {
					...e,
					affectsConfiguration: (section, scope) =>
						/^gitlens\.(?:modes?|blame|changes|heatmap|codeLens|currentLine|hovers|statusBar)\b/.test(
							section,
						)
							? true
							: originalAffectsConfiguration(section, scope),
				};
			},
		});
	}
}

export function isContainer(container: any): container is Container {
	return container instanceof Container;
}
