import type { CancellationToken, Event, MessageItem, ProgressOptions } from 'vscode';
import { CancellationTokenSource, Disposable, env, EventEmitter, l10n, window } from 'vscode';
import { fetch } from '@env/fetch.js';
import { getIsOffline } from '@env/platform.js';
import type { AIPrimaryProviders, AIProviderAndModel, AIProviders, SupportedAIModels } from '@gitlens/ai/constants.js';
import {
	anthropicProviderDescriptor,
	azureProviderDescriptor,
	deepSeekProviderDescriptor,
	geminiProviderDescriptor,
	gitKrakenProviderDescriptor,
	huggingFaceProviderDescriptor,
	mistralProviderDescriptor,
	ollamaProviderDescriptor,
	openAICompatibleProviderDescriptor,
	openAIProviderDescriptor,
	openRouterProviderDescriptor,
	simulatorProviderDescriptor,
	vscodeProviderDescriptor,
	xAIProviderDescriptor,
} from '@gitlens/ai/constants.js';
import type {
	AIActionType,
	AIModel,
	AIModelDescriptor,
	AIProviderDescriptor,
	AIProviderDescriptorWithConfiguration,
} from '@gitlens/ai/models/model.js';
import type {
	PromptTemplate,
	PromptTemplateContext,
	PromptTemplateId,
	PromptTemplateType,
	TruncationHandler,
} from '@gitlens/ai/models/promptTemplates.js';
import type {
	AIChatMessage,
	AIChatMessageRole,
	AIProvider,
	AIProviderResponse,
	AIProviderResult,
	AIResponseFormat,
	AIToolDefinition,
} from '@gitlens/ai/models/provider.js';
import type { AIProviderContext } from '@gitlens/ai/providers/context.js';
import { clearResponseFormatRejections } from '@gitlens/ai/providers/responseFormatCache.js';
import { getBackendActionType } from '@gitlens/ai/utils/ai.utils.js';
import { uncommitted, uncommittedStaged } from '@gitlens/git/models/revision.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { debounce } from '@gitlens/utils/debounce.js';
import { debug, trace } from '@gitlens/utils/decorators/log.js';
import { DedupedAsyncCache } from '@gitlens/utils/dedupedAsyncCache.js';
import { map } from '@gitlens/utils/iterable.js';
import type { Lazy } from '@gitlens/utils/lazy.js';
import { lazy } from '@gitlens/utils/lazy.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { ScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import type { Deferred } from '@gitlens/utils/promise.js';
import { getSettledValue, getSettledValues } from '@gitlens/utils/promise.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import type { Source, TelemetryEvents } from '../../constants.telemetry.js';
import type { Container } from '../../container.js';
import {
	AIError,
	AIErrorReason,
	AINoRequestDataError,
	AuthenticationRequiredError,
	classifyNetworkError,
	getPresentableErrorMessage,
} from '../../errors.js';
import type { AIFeatures } from '../../features.js';
import { isAdvancedFeature } from '../../features.js';
import type { GlRepository } from '../../git/models/repository.js';
import { showAIModelPicker, showAIProviderPicker } from '../../quickpicks/aiModelPicker.js';
import { Directive, isDirective } from '../../quickpicks/items/directive.js';
import { configuration } from '../../system/-webview/configuration.js';
import { getContext } from '../../system/-webview/context.js';
import { loadChunk } from '../../system/-webview/loadChunk.js';
import { openUrl } from '../../system/-webview/vscode/uris.js';
import type { Serialized } from '../../system/serialize.js';
import type { ServerConnection } from '../gk/serverConnection.js';
import { ensureFeatureAccess } from '../gk/utils/-webview/acount.utils.js';
import { isAiAllAccessPromotionActive } from '../gk/utils/-webview/promo.utils.js';
import {
	canPurchaseAiCredits,
	compareSubscriptionPlans,
	getSubscriptionPlanName,
	isSubscriptionPaid,
	isSubscriptionPaidPlan,
	isSubscriptionTrial,
} from '../gk/utils/subscription.utils.js';
import { AIActions } from './aiActions.js';
import { loadRepoAIIgnore } from './aiIgnore.js';
import type { AIService } from './aiService.js';
import type { AIProviderConstructor, AIProviderDescriptorWithType } from './models/model.js';
import {
	ensureAccess,
	ensureAccount,
	getOrgAIConfig,
	getOrgAIProviderOfType,
	getOrPromptApiKey,
	hasAIRelevantSubscriptionChanges,
	isProviderEnabledByOrg,
} from './utils/-webview/ai.utils.js';
import type { ResolvePromptOptions } from './utils/-webview/prompt.utils.js';
import { getLocalPromptTemplate, resolvePrompt } from './utils/-webview/prompt.utils.js';
import type { BYOKUsage } from './utils/byokUsage.utils.js';
import { aggregateBYOKUsage } from './utils/byokUsage.utils.js';

export interface AIResponse<T = void> extends AIProviderResponse<T> {
	readonly type: AIActionType;
	readonly feature: string;
}

export interface AIResult<T = void> {
	readonly model: AIModel;
	readonly promise: Promise<AIResponse<T> | 'cancelled' | undefined>;
	readonly type: AIActionType;
	readonly feature: string;
}

export interface AIResultContext extends Serialized<Omit<AIResponse<any>, 'content' | 'result'>, string> {}
export type AISourceContext<T> = Source & { context: T };

/**
 * The `GET v1/ai-tasks/usage` 200 body, per `api-docs` `v1/schemas/ai-tasks.yaml#AIUsageResponse`:
 * the shared `ApiResponseEnvelope` (`{ data: object }`) carrying an `AIUsage` record. The spec
 * declares no `error` member on 200s (application errors are non-200 `APIError`), but the live
 * endpoint sends `error: null` alongside `data` — modeled here so a non-null value can be rejected
 * defensively, mirroring gk.dev's own client.
 */
type AIUsageResponse = { data?: Record<string, unknown> | null; error?: { message?: string } | null };

/**
 * Identifies an operation that maintains its own remembered AI model, independent of the
 * global default. Picking a model from a scoped surface (the composer chip, the graph
 * compose/review/resolve mode chip) writes only to that scope's storage — the global `ai.model`
 * config and other features (commit messages, explain, etc.) are untouched.
 *
 * Declared as a value so consumers that must enumerate the scopes at runtime have a
 * compiler-checked source of truth instead of their own literal array; order is display order.
 */
export const aiModelScopes = ['compose', 'review', 'resolve'] as const;
export type AIModelScope = (typeof aiModelScopes)[number];

export interface AIModelChangeEvent {
	readonly model: AIModel | undefined;
	/** Scope whose model changed, or `undefined` when the global default changed. */
	readonly scope?: AIModelScope;
}

/**
 * GitKraken AI weekly usage standing for the active account/org — the fields of the
 * `GET v1/ai-tasks/usage` payload we consume.
 *
 * `limit === -1` means unlimited and `limit === 0` means no allowance; never conflate the two, or a
 * user with no allowance reads as having infinite AI.
 */
export interface AIUsageLimits {
	readonly limit: number;
	readonly used: number;
	readonly resetsOn: string;
	/**
	 * The organization's shared pool rollup, when the payload carries a usable one — 20% of every seat's
	 * weekly allowance funds it, which is why `limit` above reads below the plan's stated per-week figure.
	 * Same sentinels as `limit`. The payload's `remaining` is dropped: it's `limit - used`, and no
	 * consumer needs it precomputed.
	 */
	readonly organization?: { readonly used: number; readonly limit: number };
	/**
	 * This user's own consumption drawn from the shared organization pool — i.e. the slice of
	 * `organization.used` attributable to the current account, NOT a separate allowance and NOT part of
	 * `used` above (which is the personal allowance). It's what lets the pool's bar separate this user's
	 * draw from everyone else's. Supplementary like `organization`, so an absent or unusable value is
	 * `undefined` rather than a rejected record.
	 */
	readonly sharedUsed?: number;
}

type AIModelUpdateOptions = {
	/** Scope the resolve belongs to — keys the resolved-model cache and, when persisting, the write target. */
	scope?: AIModelScope;
	/**
	 * Whether to write the model to settings/storage. Only an explicit user pick earns a write —
	 * a passively-resolved fallback must never pin the user to a provider they never chose.
	 */
	persist?: boolean;
};

/** Maps an `AIActionType` to its remembered scope, or `undefined` for unscoped actions. */
export function scopeForAction(action: AIActionType): AIModelScope | undefined {
	switch (action) {
		case 'generate-commits':
			return 'compose';
		case 'review-changes':
		case 'review-orient':
			return 'review';
		case 'conflict-resolution':
			return 'resolve';
		default:
			return undefined;
	}
}

// Order matters for sorting the picker
const supportedAIProviders = new Map<AIProviders, AIProviderDescriptorWithType>([
	[
		'gitkraken',
		{
			...gitKrakenProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/gitkrakenProvider.js'),
						)
					).GitKrakenProvider,
			),
		},
	],
	[
		'vscode',
		{
			...vscodeProviderDescriptor,
			type: lazy(
				async () =>
					(await loadChunk(() => import(/* webpackChunkName: "ai" */ './vscodeProvider.js')))
						.VSCodeAIProvider,
			),
		},
	],
	[
		'anthropic',
		{
			...anthropicProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/anthropicProvider.js'),
						)
					).AnthropicProvider,
			),
		},
	],
	[
		'gemini',
		{
			...geminiProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/geminiProvider.js'),
						)
					).GeminiProvider,
			),
		},
	],
	[
		'openai',
		{
			...openAIProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/openaiProvider.js'),
						)
					).OpenAIProvider,
			),
		},
	],
	[
		'azure',
		{
			...azureProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/azureProvider.js'),
						)
					).AzureProvider,
			),
		},
	],
	[
		'mistral',
		{
			...mistralProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/mistralProvider.js'),
						)
					).MistralProvider,
			),
		},
	],
	[
		'openaicompatible',
		{
			...openAICompatibleProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() =>
								import(
									/* webpackChunkName: "ai" */ '@gitlens/ai/providers/openAICompatibleProvider.js'
								),
						)
					).OpenAICompatibleProvider,
			),
		},
	],
	[
		'ollama',
		{
			...ollamaProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/ollamaProvider.js'),
						)
					).OllamaProvider,
			),
		},
	],
	[
		'openrouter',
		{
			...openRouterProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/openRouterProvider.js'),
						)
					).OpenRouterProvider,
			),
		},
	],
	[
		'huggingface',
		{
			...huggingFaceProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/huggingFaceProvider.js'),
						)
					).HuggingFaceProvider,
			),
		},
	],
	[
		'deepseek',
		{
			...deepSeekProviderDescriptor,
			type: lazy(
				async () =>
					(
						await loadChunk(
							() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/deepSeekProvider.js'),
						)
					).DeepSeekProvider,
			),
		},
	],
	[
		'xai',
		{
			...xAIProviderDescriptor,
			type: lazy(
				async () =>
					(await loadChunk(() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/xaiProvider.js')))
						.XAIProvider,
			),
		},
	],
]);

if (DEBUG) {
	supportedAIProviders.set('simulator', {
		...simulatorProviderDescriptor,
		type: lazy(
			async () =>
				(await import(/* webpackChunkName: "__debug__" */ './__debug__simulatorProvider.js')).SimulatorProvider,
		),
	});
}

function getOrgEnabledProviderDescriptors(): AIProviderDescriptorWithType[] {
	const orgAIConfig = getOrgAIConfig();
	return [...supportedAIProviders.values()].filter(p => isProviderEnabledByOrg(p.id, orgAIConfig));
}

function getOrgEnabledProviders(): AIProviderDescriptor[] {
	return getOrgEnabledProviderDescriptors().map(p => ({ ...p, type: undefined }));
}

export interface AIRequestProvider {
	/**
	 * Get the messages for the current conversation state.
	 * Called before each AI request (including the first one).
	 * @param attempt The current attempt number (0-based)
	 */
	getMessages: (
		model: AIModel,
		reporting: TelemetryEvents['ai/generate' | 'ai/explain' | 'ai/review'],
		cancellation: CancellationToken,
		maxInputTokens: number,
		retries: number,
	) => Promise<AIChatMessage<AIChatMessageRole>[]>;

	/**
	 * Get the progress title for each attempt.
	 * @param model The AI model being used
	 * @param attempt The current attempt number (0-based)
	 */
	getProgressTitle: (model: AIModel, attempt: number) => string;

	/**
	 * Get telemetry information for each attempt.
	 * @param model The AI model being used
	 * @param attempt The current attempt number (0-based)
	 */
	getTelemetryInfo: (
		model: AIModel,
		attempt: number,
	) => {
		key: 'ai/generate' | 'ai/explain' | 'ai/review';
		data: TelemetryEvents['ai/generate' | 'ai/explain' | 'ai/review'];
	};
}

export interface AIConversationProvider<TResult> extends AIRequestProvider {
	/**
	 * Validate the AI response and return either:
	 * - { isValid: true, result: TResult } if validation passes
	 * - { isValid: false, errorMessage: string, retryPrompt: string } if validation fails
	 */
	validateResponse: (
		response: AIProviderResponse<void>,
		attempt: number,
	) => { isValid: true; result: TResult } | { isValid: false; errorMessage: string; retryPrompt: string };
}

export class AIProviderService implements AIService, Disposable {
	private readonly _onDidChangeModel = new EventEmitter<AIModelChangeEvent>();
	get onDidChangeModel(): Event<AIModelChangeEvent> {
		return this._onDidChangeModel.event;
	}

	private readonly _disposable: Disposable;
	private _model: AIModel | undefined;
	private readonly _promptTemplates = new PromiseCache<PromptTemplateId, PromptTemplate | undefined>({
		createTTL: 12 * 60 * 60 * 1000, // 12 hours,
		expireOnError: false,
	});
	private _provider: AIProvider | undefined;
	private _providerDisposable: Disposable | undefined;

	// Resolved AIModel per scope ('global' for the global default). Populated lazily by `getModel`
	// and proactively by `getOrUpdateModel` on every successful resolve — including the passive
	// fallbacks it deliberately doesn't persist, which live only here. Invalidated on config changes,
	// subscription changes, provider state changes, and `force` reads. Lets repeated silent reads
	// (graph details, composer event handler, etc.) skip the full resolve pipeline and the network
	// `provider.getModels()` call inside it.
	private readonly _modelCache = new DedupedAsyncCache<AIModelScope | 'global', AIModel | undefined>();
	// Per-provider available-models list cache. Dedupes concurrent `provider.getModels()` calls so
	// scope reads on the same provider don't each hit the network. Cleared on provider change,
	// subscription change, and force.
	private readonly _providerModelsCache = new Map<AIProviders, Promise<readonly AIModel[]>>();

	// BYOK token usage accumulated per conversation (keyed by conversationId, then provider/model),
	// reported as ONE usage report — and so one backend feature fee — when `flushBYOKUsage` is
	// called at session end.
	private readonly _pendingBYOKUsage = new Map<string, Map<string, BYOKUsage>>();

	// Cached GitKraken AI weekly usage standing (`getUsage`), keyed by `${accountId}|${orgId}` (the org id
	// is '' when there is none). The allowance is org-scoped, but the account id has to be in the key too:
	// keyed on the org alone, account B signing in inside the TTL is served account A's allowance — and
	// personal accounts all collide on ''. TTL 5 minutes, mirroring gk.dev's react-query `staleTime` —
	// short enough to reflect a reset/plan change within a session, long enough that repeated panel renders
	// don't hammer the backend. A cache hit returns the stored value even when it's `undefined`, so a
	// failing or unreachable backend isn't retried on every render; `force` evicts and refills it.
	// `PromiseCache` also single-flights concurrent reads, so a stale in-flight fetch can't re-stamp the
	// entry with a fresh TTL after an eviction (its late settle is ownership-guarded).
	private readonly _usage = new PromiseCache<string, AIUsageLimits | undefined>({
		createTTL: 5 * 60 * 1000, // 5 minutes
		expireOnError: false,
	});

	private _actions: AIActions | undefined;
	get actions(): AIActions {
		this._actions ??= new AIActions(this);
		return this._actions;
	}

	/** Whether AI is usable: enabled by the user AND allowed by the org. */
	get allowed(): boolean {
		return this.enabled && this.orgEnabled;
	}

	/** Whether the user has enabled AI features (`gitlens.ai.enabled` setting). */
	get enabled(): boolean {
		return configuration.get('ai.enabled', undefined, true);
	}

	/** Whether the org permits AI (GitKraken admin setting). Fail-open: defaults true until org settings load. */
	get orgEnabled(): boolean {
		return getContext('gitlens:gk:organization:ai:enabled', true);
	}

	constructor(
		readonly container: Container,
		private readonly connection: ServerConnection,
	) {
		this._disposable = Disposable.from(
			this.container.subscription.onDidChange(e => {
				// Prompt templates are tied to account identity & subscription state — clear on every
				// fire. Model caches are heavier, so filter to changes that can actually shift what
				// resolves (see `hasAIRelevantSubscriptionChanges`) to avoid wiping them on no-op
				// subscription ticks like session refresh.
				this._promptTemplates.clear();

				if (hasAIRelevantSubscriptionChanges(e.previous, e.current)) {
					this._modelCache.clear();
					this._providerModelsCache.clear();
					// The account id is in the usage key, so an account change already misses — but a plan or
					// verification change moves the allowance under an unchanged key, so the entry has to go
					// either way.
					this._usage.clear();
					clearResponseFormatRejections();

					// Re-resolve now rather than waiting for a consumer to ask — signing in is what makes
					// GitKraken AI resolvable, and this resolve is what fires `onDidChangeModel` so the AI
					// chips update without a reload.
					if (this.allowed) {
						void this.getModel({ silent: true });
					}
				}
			}),
			configuration.onDidChange(e => {
				// Only the keys that define the global model matter here — other `ai.*` edits (temperature,
				// custom instructions, exclusions) must not invalidate the resolved-model cache and force a
				// fresh `provider.getModels()` round trip.
				// A provider's server URL isn't part of a model id, so it can never produce the drift the
				// compare below looks for and has to invalidate on its own. Ollama only: it's the one provider
				// whose model list comes FROM that server, so a new URL can disagree about which models exist.
				// The rest ship a static list, where re-resolving provably yields the same model.
				if (configuration.changed(e, 'ai.ollama.url')) {
					if (
						this._model?.provider.id === 'ollama' ||
						this._modelCache.get('global')?.provider.id === 'ollama'
					) {
						this._modelCache.clear();
						this._providerModelsCache.delete('ollama');
						// A different server can disagree about schema support for the same model id
						clearResponseFormatRejections();
						this._model = undefined;
					}
					return;
				}

				if (!configuration.changed(e, ['ai.model', 'ai.gitkraken.model', 'ai.vscode.model'])) return;

				// Only invalidate when the configured global model actually drifted from what's
				// cached. Our own `updateEffective` writes inside `getOrUpdateModel` also trigger
				// this listener, but the cache was already populated proactively for them — a
				// matching compare lets us skip the redundant invalidate-and-reresolve cycle. An
				// external settings edit will produce a mismatch and correctly invalidate.
				if (!this._modelCache.has('global')) return;

				const cached = this._modelCache.get('global');
				const cfg = this.getConfiguredModel();
				const matches =
					cfg == null ? cached == null : cfg.provider === cached?.provider.id && cfg.model === cached.id;
				if (matches) return;

				// Drift detected — any scope that fell back to the global default could now be stale,
				// so clear everything.
				this._modelCache.clear();
			}),
		);

		if (DEBUG) {
			void import(/* webpackChunkName: "__debug__" */ './__debug__aiSimulator.js').then(m =>
				m.registerAISimulator(this.container),
			);
		}
	}

	dispose(): void {
		// Best-effort: report any BYOK usage still pending for unflushed conversations so it isn't
		// silently dropped on shutdown/reload.
		for (const conversationId of [...this._pendingBYOKUsage.keys()]) {
			void this.flushBYOKUsage(conversationId);
		}

		this._disposable.dispose();
		this._onDidChangeModel.dispose();
		this._providerDisposable?.dispose();
		this._provider?.dispose();
	}

	private createAIProviderContext(providerId?: AIProviders): AIProviderContext {
		const baseContext: AIProviderContext = {
			defaultTemperature: configuration.get('ai.modelOptions.temperature'),
			// node-fetch types are structurally compatible but nominally different from the standard Fetch API,
			// so we bridge the types here to satisfy the platform-agnostic AIProviderContext interface
			fetch: (url: string | URL, init?: RequestInit): Promise<Response> => {
				return fetch(url, init);
			},
			getApiKey: (
				config: {
					id: string;
					name: string;
					requiresAccount: boolean;
					validator?: (value: string) => boolean;
					url?: string;
				},
				silent: boolean,
			): Promise<string | undefined> => {
				return getOrPromptApiKey(
					this.container,
					{
						id: config.id as AIProviders,
						name: config.name,
						requiresAccount: config.requiresAccount,
						validator: config.validator ?? (() => true),
						url: config.url,
					},
					silent,
				);
			},
			getProviderConfig: (type: string): { enabled: boolean; key?: string; url?: string } => {
				const orgConfig = getOrgAIProviderOfType(type as AIProviders);
				if (orgConfig.url) return orgConfig;

				const userUrl = configuration.get(`ai.${type}.url` as any) as string | undefined;
				return { ...orgConfig, url: userUrl || undefined };
			},
			getOrPromptUrl: async (
				providerId: string,
				options: {
					currentUrl: string | undefined;
					title: string;
					placeholder: string;
					prompt?: string;
					validator?: (url: string) => string | undefined | Promise<string | undefined>;
				},
				silent: boolean,
			): Promise<string | undefined> => {
				const configKey = `ai.${providerId}.url` as const;
				let url = configuration.get(configKey as any) as string | undefined;
				url ||= options.currentUrl;

				if (silent) return url;

				const input = window.createInputBox();
				input.ignoreFocusOut = true;
				if (url) {
					input.value = url;
				}

				const disposables: Disposable[] = [];
				try {
					url = await new Promise<string | undefined>(resolve => {
						disposables.push(
							input.onDidHide(() => resolve(undefined)),
							input.onDidChangeValue(value => {
								if (value) {
									try {
										new URL(value);
									} catch {
										input.validationMessage = l10n.t('Please enter a valid URL');
										return;
									}
								}
								input.validationMessage = undefined;
							}),
							input.onDidAccept(async () => {
								const value = input.value.trim();
								if (!value) {
									input.validationMessage = l10n.t('Please enter a valid URL');
									return;
								}

								try {
									new URL(value);
								} catch {
									input.validationMessage = l10n.t('Please enter a valid URL');
									return;
								}
								const error = await options.validator?.(value);
								if (error) {
									input.validationMessage = error;
									return;
								}

								resolve(value);
							}),
						);

						input.title = options.title;
						input.placeholder = options.placeholder;
						input.prompt =
							options.prompt ??
							l10n.t(
								'Enter your {0} URL',
								supportedAIProviders.get(providerId as AIProviders)?.name ?? providerId,
							);
						input.show();
					});
				} finally {
					input.dispose();
					disposables.forEach(d => void d.dispose());
				}

				if (url) {
					void configuration.updateEffective(configKey as any, url);
				}

				return url;
			},
		};

		if (providerId === 'gitkraken') {
			return {
				...baseContext,
				fetch: async (url: string | URL, init?: RequestInit): Promise<Response> => {
					const urlStr = typeof url === 'string' ? url : url.toString();
					// Resolve relative URLs against the GK AI API base URL and inject GK auth/telemetry headers
					if (!urlStr.startsWith('http://') && !urlStr.startsWith('https://')) {
						const fullUrl = this.container.urls.getGkAIApiUrl(urlStr);
						// Extract apiKey from the Authorization header if present
						const headers = (init?.headers ?? {}) as Record<string, string>;
						const authHeader = headers['Authorization'] ?? headers['authorization'];
						const apiKey = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
						const gkHeaders = await this.connection.getGkHeaders(apiKey, undefined, headers);
						return fetch(fullUrl, { ...init, headers: gkHeaders });
					}
					return fetch(url, init);
				},
				getApiKey: async (
					_config: {
						id: string;
						name: string;
						requiresAccount: boolean;
						validator?: (value: string) => boolean;
						url?: string;
					},
					silent: boolean,
				): Promise<string | undefined> => {
					let session = await this.container.subscription.getAuthenticationSession();
					if (session?.accessToken) return session.accessToken;
					if (silent) return undefined;

					const result = await ensureAccount(this.container, silent);
					if (!result) return undefined;

					session = await this.container.subscription.getAuthenticationSession();
					return session?.accessToken;
				},
			};
		}

		if (providerId === 'ollama') {
			return {
				...baseContext,
				getApiKey: async (
					_config: {
						id: string;
						name: string;
						requiresAccount: boolean;
						validator?: (value: string) => boolean;
						url?: string;
					},
					silent: boolean,
				): Promise<string | undefined> => {
					// Ollama doesn't require an API key but still needs account enrollment
					const result = await ensureAccount(this.container, silent);
					if (!result) return undefined;
					return '<not applicable>';
				},
			};
		}

		return baseContext;
	}

	async enable(source?: Source): Promise<void> {
		if (this.enabled) return;

		if (this.container.telemetry.enabled) {
			this.container.telemetry.sendEvent('ai/enabled', undefined, source);
		}
		await configuration.updateEffective('ai.enabled', true);
	}

	/**
	 * Opens the GitKraken AI credit add-on purchase page, measuring the click on the way out.
	 *
	 * Shared by the weekly usage-limit notification and the Settings account panel's AI usage card (via
	 * `gitlens.ai.purchaseCredits`), which is the whole point: the destination resolves host-side against
	 * the configured gk.dev environment, so a webview can't build it, and keeping the telemetry here stops
	 * the two entry points from measuring the same purchase intent differently.
	 *
	 * Callers are expected to have already gated on `canPurchaseAiCredits` — this doesn't re-check, so the
	 * affordance and the action stay one decision rather than two that can disagree.
	 */
	async openAiCreditAddOn(source?: Source): Promise<void> {
		const sub = await this.container.subscription.getSubscription();
		this.container.telemetry.sendEvent(
			'ai/credits/addOnClicked',
			{ 'organization.role': sub.activeOrganization?.role },
			source,
		);

		await openUrl(await this.container.urls.getGkDevUrl('subscription/credit-add-on'));
	}

	/**
	 * The qualified `provider:model` explicitly remembered for `scope`, or `undefined` when the scope
	 * inherits the global default. Unlike `getModel({ scope })`, this never falls back.
	 */
	private getScopedModelId(scope: AIModelScope): AIProviderAndModel | undefined {
		return this.container.storage.get(`ai:scope:${scope}:model`);
	}

	// KEEP: compare only the target's own stored value, so picking a scope's inherited model still overrides it
	private isStoredSelection(model: AIModel, scope: AIModelScope | undefined): boolean {
		if (scope != null) {
			return this.getScopedModelId(scope) === `${model.provider.id}:${model.id}`;
		}

		const configured = this.getConfiguredModel();
		return configured?.provider === model.provider.id && configured?.model === model.id;
	}

	/**
	 * Resolves `scope`'s model together with whether that model came from the scope's own stored
	 * selection rather than the inherited default.
	 *
	 * `isOverride` requires the stored selection to also be what resolved. A stored selection whose
	 * provider has since been org-disabled or removed resolves past it to the fallback, and reporting
	 * that as an override would label a model the user isn't actually getting as their choice. The
	 * qualified-id comparison lives here because this class owns that storage encoding.
	 */
	async getScopedModel(
		scope: AIModelScope,
		options?: { silent?: boolean },
	): Promise<{ model: AIModel | undefined; isOverride: boolean }> {
		const stored = this.getScopedModelId(scope);
		const model = await this.getModel({ silent: options?.silent, scope: scope });

		return {
			model: model,
			isOverride: stored != null && model != null && `${model.provider.id}:${model.id}` === stored,
		};
	}

	/**
	 * Clears `scope`'s remembered model so it inherits the global default again.
	 */
	async clearScopedModel(scope: AIModelScope): Promise<void> {
		if (this.getScopedModelId(scope) == null) return;

		await this.container.storage.delete(`ai:scope:${scope}:model`);

		// Only this scope's resolved value is stale. Unlike `resetModels`, `_model` and
		// `_providerModelsCache` are deliberately left alone: `resetModels` clears `_model` because every
		// selection disappears at once, whereas here `getOrUpdateModel`'s reuse of `_model` is gated on a
		// model-id match, so the stale singleton can't leak into this scope's re-resolve.
		this._modelCache.delete(scope);

		this._onDidChangeModel.fire({ model: undefined, scope: scope });
	}

	/**
	 * Resolves the configured model for the given scope — the scope's Memento storage when it holds a
	 * value, otherwise the global `ai.model` config. A configured value is by definition already
	 * persisted, so callers never need to write one back.
	 */
	private getConfiguredModel(scope?: AIModelScope): AIModelDescriptor | undefined {
		const scopedQualifiedModelId =
			scope != null ? this.container.storage.get(`ai:scope:${scope}:model`) : undefined;
		const qualifiedModelId = scopedQualifiedModelId ?? configuration.get('ai.model') ?? undefined;
		if (qualifiedModelId == null) return undefined;

		const index = qualifiedModelId.indexOf(':');
		const providerId = (index === -1 ? qualifiedModelId : qualifiedModelId.substring(0, index)) as AIProviders;
		let modelId = index === -1 ? undefined : qualifiedModelId.substring(index + 1);

		if (providerId != null && this.supports(providerId)) {
			if (modelId != null) {
				return { provider: providerId, model: modelId };
			} else if (isPrimaryAIProvider(providerId)) {
				// Primary providers may store just the providerId in `ai.model` and the model id
				// in `ai.${providerId}.model`. Scoped storage always carries the qualified form,
				// so this path only matters for the global fallback.
				modelId = configuration.get(`ai.${providerId}.model`) ?? undefined;
				if (modelId != null) {
					// Model ids are in the form of `provider:model`
					if (/^(.+):(.+)$/.test(modelId)) {
						return { provider: providerId, model: modelId };
					}
				}
			}
		}

		return undefined;
	}

	async getModels(providerId?: AIProviders): Promise<readonly AIModel[]> {
		const loadModels = async (id: AIProviders, type: Lazy<Promise<AIProviderConstructor>>) => {
			return type.value.then(async t => {
				const p = new t(this.createAIProviderContext(id));
				try {
					return await p.getModels();
				} finally {
					p.dispose();
				}
			});
		};

		if (providerId != null && this.supports(providerId)) {
			const type = supportedAIProviders.get(providerId)?.type;
			if (type == null) return [];

			return loadModels(providerId, type);
		}

		const modelResults = await Promise.allSettled(
			map(supportedAIProviders.entries(), ([id, p]) => loadModels(id, p.type)),
		);

		return modelResults.flatMap(m => getSettledValue(m, []));
	}

	/**
	 * Returns the available-models list for `provider`, deduping concurrent and repeated calls via
	 * a per-providerId Promise cache. Without this, every cache-miss `getOrUpdateModel` (e.g. two
	 * scopes resolving on the same provider) independently calls `provider.getModels()` and hammers
	 * the network. Invalidated on provider change, `provider.onDidChange`, subscription change, and
	 * `force` reads.
	 */
	private getCachedProviderModels(provider: AIProvider, providerId: AIProviders): Promise<readonly AIModel[]> {
		let pending = this._providerModelsCache.get(providerId);
		if (pending == null) {
			pending = (async () => {
				try {
					const models = await provider.getModels();
					// For a provider whose list comes from a server, an empty result is a failure in disguise
					// — Ollama swallows fetch errors and returns `[]` — so don't let one stick for the session
					// and strand the user on "no models" until a reload.
					if (!models.length) {
						this._providerModelsCache.delete(providerId);
					}
					return models;
				} catch (ex) {
					// Don't cache a failure — let the next call retry.
					this._providerModelsCache.delete(providerId);
					throw ex;
				}
			})();
			this._providerModelsCache.set(providerId, pending);
		}
		return pending;
	}

	/**
	 * The model to use when nothing is configured. GitKraken AI is the only provider we ever select
	 * automatically — every other provider (Copilot, BYOK) is an explicit user choice. Every AI feature
	 * requires a verified account and a paid plan, so with no account there is no usable model at all
	 * and falling back to another provider would only offer something the user can't run.
	 */
	private async getBestFallbackModel(scope?: AIModelScope): Promise<AIModel | undefined> {
		if (!isProviderEnabledByOrg('gitkraken')) return undefined;

		const subscription = await this.container.subscription.getSubscription();
		if (!subscription.account?.verified) return undefined;

		try {
			const models = await this.getModels('gitkraken');
			// Scoped operations (compose/review/resolve) prefer a faster model over the overall default
			const scopedDefault =
				scope != null ? models.find(m => m.id === 'gemini:gemini-3-flash-preview') : undefined;
			return scopedDefault ?? models.find(m => m.default) ?? models[0];
		} catch {}

		return undefined;
	}

	async getModel(
		options?: { force?: boolean; silent?: boolean; scope?: AIModelScope },
		source?: Source,
	): Promise<AIModel | undefined> {
		const scope = options?.scope;
		const cacheKey: AIModelScope | 'global' = scope ?? 'global';

		if (options?.force) {
			// User explicitly wants to re-resolve (switch model picker, etc.) — invalidate the
			// caches for this scope so we don't short-circuit and so the picker sees a fresh
			// `provider.getModels()` list.
			this._modelCache.delete(cacheKey);
			this._providerModelsCache.clear();
			clearResponseFormatRejections();
		} else if (options?.silent) {
			// Silent reads are the hot path (graph details, composer event handler, RPC chip reads).
			// Cache hits skip the storage/config reads + `getOrUpdateModel` + `provider.getModels()`
			// network call entirely. The picker / non-silent path always falls through to the full
			// pipeline below; `getOrUpdateModel` repopulates the cache after a successful resolve.
			if (this._modelCache.has(cacheKey)) {
				const cached = this._modelCache.get(cacheKey);
				// If a cached model's provider was org-disabled since we cached it, the configured
				// model is no longer usable — drop the entry and re-resolve so the fallback path runs.
				if (cached == null || isProviderEnabledByOrg(cached.provider.id)) {
					return cached;
				}

				this._modelCache.delete(cacheKey);
			}

			return this._modelCache.getOrResolve(cacheKey, () => this.resolveModelUncached(options, source));
		}

		return this.resolveModelUncached(options, source);
	}

	private async resolveModelUncached(
		options?: { force?: boolean; silent?: boolean; scope?: AIModelScope },
		source?: Source,
	): Promise<AIModel | undefined> {
		const scope = options?.scope;
		const cfg = this.getConfiguredModel(scope);

		if (!options?.force && cfg?.provider != null && cfg?.model != null) {
			// Reading back an already-stored selection — there is nothing to write
			const model = await this.getOrUpdateModel(cfg.provider, cfg.model, { scope: scope });
			if (model != null) return model;
		}

		let chosenModel: AIModel | undefined;
		let chosenProviderId: AIProviders | undefined;
		// Only a model the user picked out of the picker below earns a write. A passively-resolved
		// fallback must never land in settings: it would pin the user to a provider they never chose (and
		// a scoped resolve's preferred model to the global default), and once written it resolves
		// successfully forever, so later changes — signing in, a new GitKraken default — never re-evaluate.
		let picked = false;
		const currentModel =
			cfg?.provider != null && cfg?.model != null
				? lazy(() => this.getOrUpdateModel(cfg.provider, cfg.model, { scope: scope }))
				: undefined;
		const fallbackModel = lazy(() => this.getBestFallbackModel(scope));

		// Gate the account once, up front. Every step below would otherwise prompt for one on its own —
		// a primary provider's `configured()` check and both pickers — so a signed-out user got a
		// sign-in prompt per step instead of a single one.
		// `undefined` when silent — the gate never runs and nothing was asked of the user.
		const allowed = options?.silent ? undefined : await ensureAccess(this.container, { showPicker: true }, source);
		// Tracks a pick the user backed out of, so it isn't later reported as a switch (see the send below).
		let cancelled = allowed === false;
		if (allowed) {
			if (!options?.force) {
				chosenModel = currentModel != null ? await currentModel.value : await fallbackModel.value;
				chosenProviderId = chosenModel?.provider.id;
			}

			const titles = getPickerTitlesForScope(scope);

			// If a provider is already selected, skip the provider step and go straight to the
			// model picker — it leads with a "Change AI Provider" entry (see `showAIModelPicker`)
			// so switching providers stays one pick away.
			let skippedProviderPicker = false;
			if (
				chosenProviderId == null &&
				cfg?.provider != null &&
				supportedAIProviders.has(cfg.provider) &&
				isProviderEnabledByOrg(cfg.provider)
			) {
				chosenProviderId = cfg.provider;
				skippedProviderPicker = true;
			}

			while (true) {
				if (chosenProviderId == null) {
					skippedProviderPicker = false;
					chosenProviderId = (await showAIProviderPicker(this.container, cfg, source, titles.provider))
						?.provider;
				}
				if (chosenProviderId == null) {
					chosenModel = undefined;
					cancelled = true;
					break;
				}

				const provider = supportedAIProviders.get(chosenProviderId);
				if (provider == null) {
					chosenModel = undefined;
					break;
				}

				if (!(await this.ensureProviderConfigured(provider, false))) {
					chosenModel = undefined;
				}

				if (chosenModel == null) {
					const result = await showAIModelPicker(
						this.container,
						chosenProviderId,
						cfg,
						source,
						titles.model,
						scope,
						skippedProviderPicker ? { availableProviders: getOrgEnabledProviders() } : undefined,
					);
					if (result == null || (isDirective(result) && result !== Directive.Back)) {
						chosenModel = undefined;
						cancelled = true;
						break;
					}
					if (result === Directive.Back) {
						chosenProviderId = undefined;
						continue;
					}

					chosenModel = result.model;
					picked = true;
				}

				break;
			}
		}

		chosenModel ??= currentModel != null ? await currentModel.value : await fallbackModel.value;
		const model =
			chosenModel == null
				? undefined
				: await this.getOrUpdateModel(chosenModel, { scope: scope, persist: picked });
		if (options?.silent) return model;
		// A pick the user backed out of is not a switch. The `??=` above deliberately falls back to the
		// configured model so the cache still warms and an opportunistic picker's caller keeps working — but
		// reporting that fallback as `ai/switchModel` counted a switch that never happened, on EVERY cancelled
		// pick (either picker, or the account gate), not just the declined gate.
		if (cancelled) return model;

		this.container.telemetry.sendEvent(
			'ai/switchModel',
			model != null
				? {
						'model.id': model.id,
						'model.provider.id': model.provider.id,
						'model.provider.name': model.provider.name,
					}
				: { failed: true },
			source,
		);

		return model;
	}

	async getProvidersConfiguration(): Promise<Map<AIProviders, AIProviderDescriptorWithConfiguration>> {
		const promises = await Promise.allSettled(
			map(
				getOrgEnabledProviderDescriptors(),
				async p =>
					[
						p.id,
						{ ...p, type: undefined, configured: await this.ensureProviderConfigured(p, true) },
					] as const,
			),
		);
		return new Map<AIProviders, AIProviderDescriptorWithConfiguration>(getSettledValues(promises));
	}

	/**
	 * Gets the GitKraken AI weekly usage standing (allowance, consumption, reset) for the active
	 * account/org, or `undefined` when there's no account or the fetch fails or returns something
	 * unusable — including on-premise enterprise orgs, which have no usage data and which GitLens has
	 * no way to detect up front; hiding the surface is the graceful-degradation path for that case.
	 *
	 * Cached for 5 minutes per account/org (see `_usage`); pass `force: true` to evict that entry and
	 * refill it, e.g. after a subscription/org change.
	 */
	@debug()
	async getUsage(options?: { force?: boolean }): Promise<AIUsageLimits | undefined> {
		const scope = getScopedLogger();

		const subscription = await this.container.subscription.getSubscription(true);
		if (subscription.account == null) {
			scope?.addExitInfo('skipped: no account');
			return undefined;
		}

		const key = `${subscription.account.id}|${subscription.activeOrganization?.id ?? ''}`;
		// A hard `delete` rather than `invalidate`: `force` means "this value is wrong now", so an in-flight
		// fetch started before the change must not be shared with this caller. Installing a successor under
		// the same key is safe — the evicted entry's late settle is ownership-guarded (see `PromiseCache`).
		if (options?.force) {
			this._usage.delete(key);
		}

		return this._usage.getOrCreate(key, () => this.fetchUsage(scope));
	}

	/**
	 * Every failure here resolves to `undefined` so the caller can hide the surface — but it must never
	 * fail SILENTLY. `handleGkUnsuccessfulResponse` returns without logging for any 4xx
	 * (`serverConnection.ts`), which is exactly the band this endpoint fails in when the token is
	 * rejected (401/403) or the path is wrong (404) — so without logging the status here, a broken
	 * allowance is indistinguishable from a legitimately absent one, in an output channel that shows
	 * nothing either way.
	 */
	private async fetchUsage(scope: ScopedLogger | undefined): Promise<AIUsageLimits | undefined> {
		try {
			const rsp = await this.connection.fetchGkApi('v1/ai-tasks/usage', { method: 'GET' });
			if (!rsp.ok) {
				scope?.error(undefined, `Unable to get AI usage: ${rsp.status} ${rsp.statusText}`);
				return undefined;
			}

			return parseAiUsageResponse(await rsp.json(), scope);
		} catch (ex) {
			scope?.error(ex, 'Unable to get AI usage');
			return undefined;
		}
	}

	private async ensureProviderConfigured(provider: AIProviderDescriptorWithType, silent: boolean): Promise<boolean> {
		if (provider.id === this._provider?.id) return this._provider.configured(silent);

		const type = await provider.type.value;
		if (type == null) return false;

		const p = new type(this.createAIProviderContext(provider.id));
		try {
			return await p.configured(silent);
		} finally {
			p.dispose();
		}
	}

	private getOrUpdateModel(model: AIModel, options?: AIModelUpdateOptions): Promise<AIModel | undefined>;
	private getOrUpdateModel<T extends AIProviders>(
		providerId: T,
		modelId: string,
		options?: AIModelUpdateOptions,
	): Promise<AIModel | undefined>;
	private async getOrUpdateModel(
		modelOrProviderId: AIModel | AIProviders,
		modelIdOrOptions?: string | AIModelUpdateOptions,
		maybeOptions?: AIModelUpdateOptions,
	): Promise<AIModel | undefined> {
		let providerId: AIProviders;
		let model: AIModel | undefined;
		let modelId: string | undefined;
		let options: AIModelUpdateOptions | undefined;
		if (typeof modelOrProviderId === 'string') {
			providerId = modelOrProviderId;
			modelId = typeof modelIdOrOptions === 'string' ? modelIdOrOptions : undefined;
			options = maybeOptions ?? (typeof modelIdOrOptions === 'object' ? modelIdOrOptions : undefined);
		} else {
			model = modelOrProviderId;
			providerId = model.provider.id;
			options = typeof modelIdOrOptions === 'object' ? modelIdOrOptions : undefined;
		}

		const scope = options?.scope;

		if (providerId && !isProviderEnabledByOrg(providerId)) {
			// Only clear the singleton cache when working on the global default — the cache
			// represents "currently active global provider/model", not scoped state.
			if (scope == null) {
				this._provider = undefined;
				this._model = undefined;
			}
			return undefined;
		}

		let changed = false;

		if (providerId !== this._provider?.id) {
			changed = true;
			const oldProviderId = this._provider?.id;
			this._providerDisposable?.dispose();
			this._provider?.dispose();
			if (oldProviderId != null) {
				// Old provider's models list is no longer relevant to anyone awaiting `_provider`.
				this._providerModelsCache.delete(oldProviderId);
			}

			const type = await supportedAIProviders.get(providerId)?.type.value;
			if (type == null) {
				this._provider = undefined;
				this._model = undefined;

				return undefined;
			}

			this._provider = new type(this.createAIProviderContext(providerId));
			const newProvider = this._provider;
			this._providerDisposable = newProvider?.onDidChange?.(
				debounce(async () => {
					// Provider's internal state changed (VSCode chat models list updated, etc.) —
					// drop the resolved/list caches so subsequent reads pick up the new state.
					this._modelCache.clear();
					this._providerModelsCache.delete(providerId);

					// Validate the singleton against the fresh models list — the provider may have
					// un-registered the model that's currently selected. Without this, the next read
					// would cache-miss, fall into `getOrUpdateModel`, match `modelId === _model.id`,
					// and return the now-removed model.
					if (this._model != null && this._provider === newProvider) {
						const models = await this.getCachedProviderModels(newProvider, providerId);
						if (models.some(m => m.id === this._model?.id)) return;

						this._model = undefined;
					} else if (this._model != null) {
						return;
					}

					const model = await this.getModel({ silent: true });
					if (model == null) return;

					this._onDidChangeModel.fire({ model: model, scope: undefined });
				}, 250),
				this,
			);
		}

		if (model == null) {
			if (modelId != null && modelId === this._model?.id) {
				model = this._model;
			} else {
				changed = true;

				const models = await this.getCachedProviderModels(this._provider, providerId);
				model = models?.find(m => m.id === modelId);
				if (model == null) {
					this._model = undefined;
					// Cache the "no model configured" outcome so silent reads don't keep re-running
					// the full pipeline (and re-hitting the network) just to land back on `undefined`.
					this._modelCache.set(scope ?? 'global', undefined);
					return undefined;
				}
			}
		} else if (model.id !== this._model?.id) {
			changed = true;
		}

		this._model = model;
		// Mirror the resolved value into the per-scope cache. This is the source of truth for the
		// hot `getModel({ silent: true })` path — populated here on every successful resolve so
		// subsequent reads (including same-scope re-reads from event handlers) skip the network.
		this._modelCache.set(scope ?? 'global', model);

		const persist = options?.persist === true && !this.isStoredSelection(model, scope);
		if (changed || persist) {
			if (persist) {
				if (scope != null) {
					// Scoped persistence: only the scope's Memento key is updated. The global default
					// `ai.model` config is intentionally NOT touched so other features keep their model.
					// Scoped storage uses the fully qualified `provider:model` form for ALL providers
					// (including primaries) so a single read resolves the model without consulting any
					// global `ai.${providerId}.model` config — keeping scope isolation airtight.
					const qualified: AIProviderAndModel = `${model.provider.id}:${model.id}`;
					await this.container.storage.store(`ai:scope:${scope}:model`, qualified);
				} else if (isPrimaryAIProviderModel(model)) {
					await configuration.updateEffective(`ai.model`, model.provider.id);
					await configuration.updateEffective(`ai.${model.provider.id}.model`, model.id);
				} else {
					await configuration.updateEffective(
						`ai.model`,
						`${model.provider.id}:${model.id}` as SupportedAIModels,
					);
				}

				// KEEP: the config listener can't do this (its 'global' compare already matches), and it must
				// follow the writes so a read racing them can't re-cache the old default
				if (scope == null) {
					for (const s of aiModelScopes) {
						if (this.getScopedModelId(s) == null) {
							this._modelCache.delete(s);
						}
					}
				}
			}
			this._onDidChangeModel.fire({ model: model, scope: scope });
		}

		return model;
	}

	/**
	 * Resolves an AI provider instance scoped to a single request. Always constructs a fresh
	 * provider rather than returning the cached `this._provider` — even when the ids match —
	 * because a concurrent `getOrUpdateModel(different-provider)` would otherwise dispose the
	 * cached instance mid-flight on an unrelated request. Provider construction is cheap;
	 * decoupling lifetime is the safer trade-off. The caller MUST `dispose()` when finished.
	 */
	private async getProviderForModel(
		model: AIModel,
	): Promise<{ provider: AIProvider; dispose: () => void } | undefined> {
		const type = await supportedAIProviders.get(model.provider.id)?.type.value;
		if (type == null) return undefined;

		const provider = new type(this.createAIProviderContext(model.provider.id));
		return { provider: provider, dispose: () => provider.dispose() };
	}

	private async ensureFeatureAccess(feature: AIFeatures, source: Source): Promise<boolean> {
		if (!(await ensureAccess(this.container, undefined, source))) return false;

		let label;
		switch (feature) {
			case 'generate-searchQuery':
				label = isAdvancedFeature(feature)
					? l10n.t('AI-powered search requires GitLens Advanced or a trial')
					: l10n.t('AI-powered search requires GitLens Pro or a trial');
				break;

			default:
				label = isAdvancedFeature(feature)
					? l10n.t('This AI preview feature requires GitLens Advanced or a trial')
					: l10n.t('This AI feature requires GitLens Pro or a trial');
		}

		if (!(await ensureFeatureAccess(this.container, label, feature, source))) {
			return false;
		}

		return true;
	}

	@debug({
		args: (action, model, _, source) => ({
			action: action,
			model: model ? `${model.provider.id}/${model.id}` : undefined,
			source: source,
		}),
	})
	async sendRequest<T extends AIActionType>(
		action: T,
		model: AIModel | undefined,
		provider: AIRequestProvider,
		source: Source,
		options?: {
			cancellation?: CancellationToken;
			/** Session-scoped ID sent to the GitKraken backend (as `GK-Conversation-ID`) so its flat
			 *  per-feature fee is charged once per session instead of once per request. Multi-call
			 *  features should pass the same ID for every request in a user-facing session. Also defers
			 *  BYOK usage reporting — the caller MUST call {@link flushBYOKUsage} when the session ends. */
			conversationId?: string;
			generating?: Deferred<AIModel>;
			modelOptions?: { outputTokens?: number; temperature?: number };
			progress?: ProgressOptions;
			/** Schema for native structured output on capable provider+model combos; ignored elsewhere */
			responseFormat?: AIResponseFormat;
			/** Suppresses the interactive error notifications (retry / switch-model / upgrade prompts) this
			 *  service otherwise shows and *awaits*. Required for any driven multi-step run: a notification
			 *  carrying buttons doesn't auto-dismiss, so an un-actioned one parks the request and freezes
			 *  whatever is driving it. Pair with {@link throwAIErrors} so the caller still receives the
			 *  reason and can report it in its own UI. */
			silent?: boolean;
			throwAIErrors?: boolean;
			/** The caller has another way to run a request too large for the model, so the too-large notification
			 *  (and its Switch Model offer) would only be noise: the error is thrown to it instead. */
			tooLargeHandled?: boolean;
			/** Tools to advertise to the model. Silently dropped for providers that don't support them,
			 *  so callers don't need to know which provider resolved. */
			tools?: readonly AIToolDefinition[];
		},
	): Promise<AIProviderResult<void> | 'cancelled' | undefined> {
		const scope = getScopedLogger();
		if (model != null) {
			scope?.addExitInfo(`model: ${model.provider.id}/${model.id}`);
		}

		if (!(await this.ensureFeatureAccess(action, source))) {
			scope?.setFailed('cancelled: no feature access');
			return 'cancelled';
		}

		model ??= await this.getModel({ scope: scopeForAction(action) }, source);
		if (model == null || options?.cancellation?.isCancellationRequested) {
			scope?.setFailed(model != null ? 'cancelled: user cancelled' : 'cancelled: no model set');
			options?.generating?.cancel();
			return 'cancelled';
		}

		const telementry = provider.getTelemetryInfo(model, 0);
		// Stamped here, not in each caller's `getTelemetryInfo`, so it also lands on the failure paths
		// below — where an unattributable request is most costly to investigate.
		telementry.data.conversationId = options?.conversationId;

		// Resolve the provider for the resolved model independent of `this._provider` — the
		// singleton cache reflects whichever `getModel` ran most recently, which races with
		// concurrent ops on different models. Ownership transfers to the inner promise once
		// the request loop owns it; until then, every early-return path must dispose.
		const requestProviderRef = await this.getProviderForModel(model);
		if (requestProviderRef == null) {
			scope?.setFailed('cancelled: provider not available');
			options?.generating?.cancel();
			return 'cancelled';
		}

		let providerDisposed = false;
		const disposeRequestProvider = () => {
			if (providerDisposed) return;

			providerDisposed = true;
			requestProviderRef.dispose();
		};

		const cancellationSource = new CancellationTokenSource();
		if (options?.cancellation) {
			options.cancellation.onCancellationRequested(() => cancellationSource.cancel());
		}
		const cancellation = cancellationSource.token;

		const isGkModel = model.provider.id === 'gitkraken';
		if (isGkModel) {
			await this.showAiAllAccessNotificationIfNeeded(true);
		}

		if (cancellation.isCancellationRequested) {
			scope?.setFailed('cancelled: user cancelled');
			this.container.telemetry.sendEvent(
				telementry.key,
				{ ...telementry.data, failed: true, 'failed.reason': 'user-cancelled' },
				source,
			);

			options?.generating?.cancel();
			disposeRequestProvider();
			return 'cancelled';
		}

		let apiKey: string | undefined;
		try {
			apiKey = await requestProviderRef.provider.getApiKey(false);
		} catch (ex) {
			if (isCancellationError(ex)) {
				scope?.setFailed('cancelled: user cancelled');
				this.container.telemetry.sendEvent(
					telementry.key,
					{ ...telementry.data, failed: true, 'failed.reason': 'user-cancelled' },
					source,
				);

				options?.generating?.cancel();
				disposeRequestProvider();
				return 'cancelled';
			}

			disposeRequestProvider();
			throw ex;
		}

		if (cancellation.isCancellationRequested) {
			scope?.setFailed('cancelled: user cancelled');
			this.container.telemetry.sendEvent(
				telementry.key,
				{ ...telementry.data, failed: true, 'failed.reason': 'user-cancelled' },
				source,
			);

			options?.generating?.cancel();
			disposeRequestProvider();
			return 'cancelled';
		}

		if (apiKey == null) {
			scope?.setFailed('failed: Not authorized');
			this.container.telemetry.sendEvent(
				telementry.key,
				{ ...telementry.data, failed: true, 'failed.reason': 'error', 'failed.error': 'Not authorized' },
				source,
			);

			options?.generating?.cancel();
			disposeRequestProvider();
			return undefined;
		}

		const promise = (async (): Promise<AIProviderResponse<void> | 'cancelled' | undefined> => {
			let fulfilled = false;
			try {
				while (true) {
					const controller = new AbortController();
					const cancellationListener = cancellation.onCancellationRequested(() => controller.abort());
					const start = performance.now();
					try {
						if (getIsOffline()) {
							throw new AIError(AIErrorReason.NoNetwork);
						}

						const requestPromise = requestProviderRef.provider.sendRequest(
							action,
							model,
							apiKey,
							provider.getMessages.bind(this, model, telementry.data, cancellation),
							{
								signal: controller.signal,
								modelOptions: options?.modelOptions,
								conversationId: options?.conversationId,
								responseFormat: options?.responseFormat,
								// Drop tools for providers whose wire format can't carry them — the caller
								// sees no `toolCalls` back and falls through to its text-only path.
								tools: requestProviderRef.provider.supportsTools ? options?.tools : undefined,
							},
						);
						if (!fulfilled) {
							options?.generating?.fulfill(model);
							fulfilled = true;
						}

						const result = await (options?.progress != null
							? window.withProgress(
									{
										...options.progress,
										cancellable: true,
										title: provider.getProgressTitle(model, 0),
									},
									(_progress, token) => {
										token.onCancellationRequested(() => cancellationSource.cancel());
										return requestPromise;
									},
								)
							: requestPromise);

						telementry.data['output.length'] = result?.content?.length;
						telementry.data['usage.promptTokens'] = result?.usage?.promptTokens;
						telementry.data['usage.completionTokens'] = result?.usage?.completionTokens;
						telementry.data['usage.totalTokens'] = result?.usage?.totalTokens;
						telementry.data['usage.limits.used'] = result?.usage?.limits?.used;
						telementry.data['usage.limits.limit'] = result?.usage?.limits?.limit;
						telementry.data['usage.limits.resetsOn'] = result?.usage?.limits?.resetsOn?.toISOString();

						scope?.addExitInfo(`id: ${result?.id}`);
						this.container.telemetry.sendEvent(
							telementry.key,
							{ ...telementry.data, duration: performance.now() - start, id: result?.id },
							source,
						);

						if (result != null && supportedAIProviders.get(model.provider.id)?.requiresUserKey) {
							// Within a conversation, defer reporting — each report is charged the flat
							// per-feature fee, so the session's many calls are aggregated into ONE report
							// sent by `flushBYOKUsage` when the session ends.
							if (options?.conversationId != null) {
								this.accumulateBYOKUsage(options.conversationId, action, result);
							} else {
								void this.reportBYOKUsage(action, result);
							}
						}

						if (!isGkModel) {
							void this.showAiAllAccessNotificationIfNeeded();
						}

						return result;
					} catch (ex) {
						if (isCancellationError(ex)) {
							scope?.setFailed('cancelled: user cancelled');
							this.container.telemetry.sendEvent(
								telementry.key,
								{
									...telementry.data,
									duration: performance.now() - start,
									failed: true,
									'failed.reason': 'user-cancelled',
								},
								source,
							);

							if (!fulfilled) {
								options?.generating?.cancel();
							}
							return 'cancelled';
						}

						const networkReason = ex instanceof AIError ? undefined : classifyNetworkError(ex);
						const error =
							networkReason != null
								? new AIError(networkReason, ex instanceof Error ? ex : undefined)
								: ex;

						if (error instanceof AIError) {
							scope?.setFailed(
								`failed: ${error.diagnosticString}${error.original ? ` (${String(error.original)})` : ''}`,
							);

							this.container.telemetry.sendEvent(
								telementry.key,
								{
									...telementry.data,
									duration: performance.now() - start,
									failed: true,
									'failed.error': error.diagnosticString,
									'failed.error.detail': error.original ? String(error.original) : undefined,
								},
								source,
							);

							// A VS Code notification carrying buttons doesn't auto-dismiss, so anything this
							// request `await`s below parks it — and with it anything driving it. The terminal
							// arms therefore detach their notification (`void (async () => …)()`) and end the
							// request immediately, keeping their offer live for whenever it's clicked; only the
							// retry arms still await, because the answer drives `continue`. Driven callers opt
							// out of the whole interactive tier regardless and surface the failure in their own
							// UI; they pass `throwAIErrors` so the reason survives for them to classify.
							if (options?.silent) {
								if (!fulfilled) {
									options?.generating?.cancel();
								}
								if (options?.throwAIErrors) throw error;

								return undefined;
							}

							switch (error.reason) {
								case AIErrorReason.NoNetwork:
								case AIErrorReason.Unreachable: {
									const retry: MessageItem = { title: l10n.t('Retry') };
									const result = await window.showErrorMessage(
										error.reason === AIErrorReason.NoNetwork
											? l10n.t(
													'Unable to reach the AI service. Please check your internet connection and try again.',
												)
											: l10n.t('The AI service is temporarily unreachable. Please try again.'),
										retry,
									);
									if (cancellation.isCancellationRequested) {
										if (!fulfilled) {
											options?.generating?.cancel();
										}
										return 'cancelled';
									}
									if (result === retry) continue;

									if (!fulfilled) {
										options?.generating?.cancel();
									}
									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.NoRequestData:
									void window.showInformationMessage(getPresentableErrorMessage(error));
									if (options?.throwAIErrors) throw error;

									return undefined;

								case AIErrorReason.NoEntitlement: {
									void (async () => {
										const sub = await this.container.subscription.getSubscription();

										if (isSubscriptionPaid(sub)) {
											const plan =
												compareSubscriptionPlans(sub.plan.actual.id, 'advanced') <= 0
													? 'teams'
													: 'advanced';

											const upgrade = {
												title: l10n.t('Upgrade to {0}', getSubscriptionPlanName(plan)),
											};
											const result = await window.showErrorMessage(
												l10n.t(
													"This AI feature isn't included in your current plan. Please upgrade and try again.",
												),
												upgrade,
											);

											if (result === upgrade) {
												void this.container.subscription.manageSubscription(source);
											}
										} else if (isSubscriptionTrial(sub)) {
											// A trial's actual plan is Community, so it must not fall through to the unpaid
											// "upgrade to Pro" pitch. Tier-gated features are already blocked against the
											// effective plan by `ensureFeatureAccess`, so the remedy is buying the trialed plan.
											const effectiveId = sub.plan.effective.id;
											const plan = isSubscriptionPaidPlan(effectiveId) ? effectiveId : 'pro';
											const planName = getSubscriptionPlanName(plan);

											const upgrade = { title: l10n.t('Upgrade to {0}', planName) };
											const result = await window.showErrorMessage(
												l10n.t(
													"This AI feature isn't included in your GitLens {0} trial. Please upgrade to {0} and try again.",
													planName,
												),
												upgrade,
											);

											if (result === upgrade) {
												void this.container.subscription.upgrade(plan, source);
											}
										} else {
											// Users without accounts would never get here since they would have been blocked by `ensureFeatureAccess`
											const upgrade = { title: l10n.t('Upgrade to Pro') };
											const result = await window.showErrorMessage(
												l10n.t(
													'Please upgrade to GitLens Pro to access this AI feature and try again.',
												),
												upgrade,
											);

											if (result === upgrade) {
												void this.container.subscription.upgrade('pro', source);
											}
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.RequestTooLarge: {
									if (options?.tooLargeHandled) throw error;

									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'Your request is too large. Please reduce the size of your request or switch to a different model, and then try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.UserQuotaExceeded: {
									// An external provider's own limit (e.g. Copilot's) has nothing to do with GitKraken
									// credits, so don't read the subscription or offer to buy any.
									if (error.provider != null && error.provider.id !== 'gitkraken') {
										void (async () => {
											const switchModel: MessageItem = { title: l10n.t('Switch Model') };
											const result = await window.showErrorMessage(
												getPresentableErrorMessage(error),
												switchModel,
											);
											if (result === switchModel) {
												void this.switchModel(source);
											}
										})().catch((ex: unknown) =>
											scope?.error(ex, 'Failed to show AI error notification'),
										);

										if (options?.throwAIErrors) throw error;

										return undefined;
									}

									void (async () => {
										const sub = await this.container.subscription.getSubscription();
										// Kept for telemetry — the purchase gate itself is the shared predicate the
										// Settings AI usage card also renders from, so the two can't disagree.
										const role = sub.activeOrganization?.role;

										if (canPurchaseAiCredits(sub)) {
											const getMoreCredits: MessageItem = {
												title: l10n.t('Get More Credits'),
											};
											const dismiss: MessageItem = {
												title: l10n.t('Dismiss'),
												isCloseAffordance: true,
											};
											const result = await window.showErrorMessage(
												l10n.t(
													"Your request could not be completed because you've reached the weekly usage included in your plan. Purchase additional AI credits to keep using GitKraken AI.",
												),
												getMoreCredits,
												dismiss,
											);

											if (result === getMoreCredits) {
												void this.openAiCreditAddOn(source);
											} else {
												this.container.telemetry.sendEvent(
													'ai/credits/addOnDismissed',
													{ 'organization.role': role },
													source,
												);
											}
										} else {
											const ok: MessageItem = {
												title: l10n.t('OK'),
												isCloseAffordance: true,
											};
											await window.showErrorMessage(
												l10n.t(
													"Your request could not be completed because you've reached the weekly usage included in your plan. Contact your organization admin or owner to request more AI credits.",
												),
												ok,
											);

											this.container.telemetry.sendEvent(
												'ai/credits/addOnDismissed',
												{ 'organization.role': role },
												source,
											);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.RateLimitExceeded: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'Rate limit exceeded. Please wait a few moments or switch to a different model, and then try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.RateLimitOrFundsExceeded: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'Rate limit exceeded, or your account is out of funds. Please wait a few moments, check your account balance, or switch to a different model, and then try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.ServiceCapacityExceeded: {
									void window.showErrorMessage(
										l10n.t(
											'GitKraken AI is temporarily unable to process your request due to high volume. Please wait a few moments and try again. If this issue persists, please contact support.',
										),
										l10n.t('OK'),
									);
									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.ModelUnavailable: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											getPresentableErrorMessage(error),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.ModelNotSupported: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'The selected model is not supported for this request. Please select a different model and try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.Unauthorized: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'You do not have access to the selected model. Please select a different model and try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
								case AIErrorReason.DeniedByUser: {
									void (async () => {
										const switchModel: MessageItem = { title: l10n.t('Switch Model') };
										const result = await window.showErrorMessage(
											l10n.t(
												'You have denied access to the selected model. Please provide access or select a different model, and then try again.',
											),
											switchModel,
										);
										if (result === switchModel) {
											void this.switchModel(source);
										}
									})().catch((ex: unknown) =>
										scope?.error(ex, 'Failed to show AI error notification'),
									);

									if (options?.throwAIErrors) throw error;

									return undefined;
								}
							}

							if (options?.throwAIErrors) throw error;

							return undefined;
						}

						scope?.setFailed(`failed: ${String(ex)}${ex.original ? ` (${String(ex.original)})` : ''}`);
						this.container.telemetry.sendEvent(
							telementry.key,
							{
								...telementry.data,
								duration: performance.now() - start,
								failed: true,
								'failed.error': String(ex),
								'failed.error.detail': ex.original ? String(ex.original) : undefined,
							},
							source,
						);
						throw ex;
					} finally {
						cancellationListener.dispose();
					}
				}
			} finally {
				disposeRequestProvider();
			}
		})();

		return { model: model, promise: promise };
	}

	private async reportBYOKUsage(action: AIActionType, response: AIProviderResponse<void>): Promise<void> {
		const model = response.model;
		const promptTokens = response.usage?.promptTokens;
		const completionTokens = response.usage?.completionTokens;
		const totalTokens = response.usage?.totalTokens ?? (promptTokens ?? 0) + (completionTokens ?? 0);

		// API requires total_tokens >= 1
		if (totalTokens < 1) return;

		await this.postBYOKUsageReport(model.provider.id, model.id, action, totalTokens, promptTokens);
	}

	/**
	 * Accumulates a BYOK response's token usage under its conversation instead of reporting it
	 * immediately — the backend charges a flat per-feature fee per report, so a multi-call session
	 * reports once, via {@link flushBYOKUsage}, when it ends.
	 */
	private accumulateBYOKUsage(
		conversationId: string,
		action: AIActionType,
		response: AIProviderResponse<void>,
	): void {
		const model = response.model;
		const promptTokens = response.usage?.promptTokens;
		const completionTokens = response.usage?.completionTokens;
		const totalTokens = response.usage?.totalTokens ?? (promptTokens ?? 0) + (completionTokens ?? 0);
		if (totalTokens < 1) return;

		let buckets = this._pendingBYOKUsage.get(conversationId);
		if (buckets == null) {
			buckets = new Map();
			this._pendingBYOKUsage.set(conversationId, buckets);
		}

		const key = `${model.provider.id}/${model.id}`;
		const bucket = buckets.get(key);
		if (bucket == null) {
			// A conversation is one piece of work, so it reports one action: whichever opened it. The
			// aggregate takes its action from whichever bucket holds the most tokens, so without this a
			// session that mixes actions — a compose whose user also regenerates a commit message — could
			// be reported as the wrong one once a model switch put the bulk of the tokens in the later
			// bucket.
			const openedWith = buckets.values().next().value?.action;
			buckets.set(key, {
				provider: model.provider.id,
				model: model.id,
				action: openedWith ?? action,
				totalTokens: totalTokens,
				inputTokens: promptTokens ?? 0,
			});
		} else {
			bucket.totalTokens += totalTokens;
			bucket.inputTokens += promptTokens ?? 0;
		}
	}

	/**
	 * Sends the single aggregated BYOK usage report for a conversation started via `sendRequest`'s
	 * `conversationId` option. Call when the user-facing session ends (applied/discarded/disposed).
	 * No-op when nothing was accumulated, so it's safe to call repeatedly (e.g. discard then dispose).
	 */
	async flushBYOKUsage(conversationId: string): Promise<void> {
		const buckets = this._pendingBYOKUsage.get(conversationId);
		this._pendingBYOKUsage.delete(conversationId);
		if (buckets == null) return;

		const usage = aggregateBYOKUsage(buckets.values());
		if (usage == null) return;

		await this.postBYOKUsageReport(
			usage.provider,
			usage.model,
			usage.action,
			usage.totalTokens,
			usage.inputTokens > 0 ? usage.inputTokens : undefined,
		);
	}

	private async postBYOKUsageReport(
		provider: AIProviders,
		model: string,
		action: AIActionType,
		totalTokens: number,
		inputTokens?: number,
	): Promise<void> {
		try {
			await this.connection.fetchGkApi('v1/ai-tasks/usage/reports', {
				method: 'POST',
				body: JSON.stringify({
					provider: provider,
					model: model,
					task_type: 'message-prompt',
					action: getBackendActionType(action),
					total_tokens: totalTokens,
					...(inputTokens != null && { input_tokens: inputTokens }),
				}),
			});
		} catch {}
	}

	/**
	 * Generic conversation loop for AI requests with validation and retry logic.
	 *
	 * This method handles the common pattern of:
	 * 1. Making an AI request
	 * 2. Validating the response
	 * 3. If invalid, continuing the conversation with feedback
	 * 4. Retrying up to maxAttempts times
	 *
	 * @template TResult The type of the final result after validation
	 */
	@debug({
		args: (action, model, _, source) => ({
			action: action,
			model: model ? `${model.provider.id}/${model.id}` : undefined,
			source: source,
		}),
	})
	async sendRequestConversation<TResult>(
		action: AIActionType,
		model: AIModel | undefined,
		provider: AIConversationProvider<TResult>,
		source: Source,
		options?: {
			cancellation?: CancellationToken;
			generating?: Deferred<AIModel>;
			progress?: ProgressOptions;
			modelOptions?: { outputTokens?: number; temperature?: number };
			maxAttempts?: number;
			/** Schema for native structured output on capable provider+model combos; ignored elsewhere */
			responseFormat?: AIResponseFormat;
		},
	): Promise<{ response: AIProviderResponse<void>; result: TResult } | 'cancelled' | undefined> {
		const maxAttempts = options?.maxAttempts ?? 4;
		let attempt = 0;
		let response: AIProviderResponse<void> | 'cancelled' | undefined;

		// Conversation loop
		while (attempt < maxAttempts) {
			// Capture attempt for closures
			const currentAttempt = attempt;

			const result = await this.sendRequest(
				action,
				model,
				{
					getMessages: provider.getMessages,
					getProgressTitle: model => provider.getProgressTitle(model, currentAttempt),
					getTelemetryInfo: model => provider.getTelemetryInfo(model, currentAttempt),
				},
				source,
				options,
			);
			if (result == null || result === 'cancelled') return result;

			// Await the promise to get the actual response
			response = await result.promise;

			if (response === 'cancelled' || response == null) {
				return response;
			}

			// Validate response
			const validationResult = provider.validateResponse(response, attempt);

			if (validationResult.isValid) {
				return { response: response, result: validationResult.result };
			}

			Logger.warn(
				undefined,
				'AIProviderService',
				'sendRequestWithConversation',
				`Validation failed on attempt ${attempt + 1}: ${validationResult.errorMessage}`,
			);

			// If this was the last attempt, throw the error
			if (attempt === maxAttempts - 1) {
				throw new Error(validationResult.errorMessage);
			}

			// Handler needs to append retry prompt to conversation for next iteration
			// This is done in the getMessages callback

			attempt++;
		}

		return undefined;
	}

	async getChanges(
		changesOrRepo: string | string[] | GlRepository,
		options?: { cancellation?: CancellationToken; context?: string; progress?: ProgressOptions },
	): Promise<string | undefined> {
		let changes: string;
		let repoPath: string | undefined;

		if (typeof changesOrRepo === 'string') {
			changes = changesOrRepo;
		} else if (Array.isArray(changesOrRepo)) {
			changes = changesOrRepo.join('\n');
		} else {
			repoPath = changesOrRepo.path;
			// The rules can drop a rename out of an excluded path only if the diff names it, which `diff.renames=false` stops
			let diff = await changesOrRepo.git.diff.getDiff?.(uncommittedStaged, undefined, { renames: 'copies' });
			if (!diff?.contents) {
				diff = await changesOrRepo.git.diff.getDiff?.(uncommitted, undefined, { renames: 'copies' });
				if (!diff?.contents) {
					throw new AINoRequestDataError(l10n.t('No changes to generate a commit message from.'));
				}
			}
			if (options?.cancellation?.isCancellationRequested) return undefined;

			changes = diff.contents;
		}

		// Filter ignored files when we have a repository path
		if (repoPath != null && changes) {
			const aiIgnore = await loadRepoAIIgnore(this.container, repoPath);
			changes = aiIgnore.filterDiff(changes).diff;
			// Every file excluded leaves nothing to ask about, which callers report as having no changes
			if (!changes) return undefined;
		}

		return changes;
	}

	async getPrompt<T extends PromptTemplateType>(
		templateType: T,
		model: AIModel,
		context: PromptTemplateContext<T>,
		maxInputTokens: number | undefined,
		retries: number | undefined,
		reporting: TelemetryEvents['ai/generate' | 'ai/explain' | 'ai/review'] | undefined,
		truncationHandler?: TruncationHandler<T>,
		options?: ResolvePromptOptions,
	): Promise<{ prompt: string; truncated: boolean }>;

	async getPrompt<T extends PromptTemplateType>(
		templateType: T,
		model: undefined,
		context: PromptTemplateContext<T>,
		maxInputTokens?: undefined,
		retries?: undefined,
		reporting?: undefined,
		truncationHandler?: undefined,
		options?: undefined,
	): Promise<{ prompt: string; truncated: boolean }>;

	async getPrompt<T extends PromptTemplateType>(
		templateType: T,
		model: AIModel | undefined,
		context: PromptTemplateContext<T>,
		maxInputTokens?: number | undefined,
		retries?: number | undefined,
		reporting?: TelemetryEvents['ai/generate' | 'ai/explain' | 'ai/review'] | undefined,
		truncationHandler?: TruncationHandler<T>,
		options?: ResolvePromptOptions,
	): Promise<{ prompt: string; truncated: boolean }> {
		const promptTemplate = await this.getPromptTemplate(templateType, model);
		if (promptTemplate == null) {
			debugger;
			throw new Error(`No prompt template found for ${templateType}`);
		}

		if ('instructions' in context && context.instructions) {
			// Wrap a copy — getMessages callbacks re-invoke this on provider retries, so mutating the
			// caller's context would stack the preamble
			context = {
				...context,
				instructions: `Carefully follow these additional instructions (provided directly by the user), but do not deviate from the output structure:\n${context.instructions}`,
			};
		}

		// Handle the two overload cases
		if (model == null) {
			return resolvePrompt(undefined, promptTemplate, context, undefined, undefined, undefined, undefined);
		}

		return resolvePrompt(
			model,
			promptTemplate,
			context,
			maxInputTokens,
			retries,
			reporting,
			truncationHandler,
			options,
		);
	}

	@trace({
		args: (templateType, model) => ({
			templateType: templateType,
			model: model ? `${model.provider.id}/${model.id}` : undefined,
		}),
	})
	private async getPromptTemplate<T extends PromptTemplateType>(
		templateType: T,
		model: AIModel | undefined,
	): Promise<PromptTemplate | undefined> {
		const scope = getScopedLogger();

		const template = getLocalPromptTemplate(templateType, model);
		const templateId = template?.id ?? templateType;

		return this._promptTemplates.getOrCreate(templateId, async cancellable => {
			if (!(await this.container.subscription.getSubscription()).account) {
				return template;
			}

			try {
				const url = this.container.urls.getGkAIApiUrl(`templates/message-prompt/${templateId}`);
				const rsp = await fetch(url, {
					headers: await this.connection.getGkHeaders(undefined, undefined, { Accept: 'application/json' }),
				});
				if (!rsp.ok) {
					if (rsp.status === 404) {
						Logger.warn(
							scope,
							`${rsp.status} (${rsp.statusText}): Failed to get prompt template '${templateId}' (${url})`,
						);
						return template;
					}

					if (rsp.status === 401) throw new AuthenticationRequiredError();
					throw new Error(
						`${rsp.status} (${rsp.statusText}): Failed to get prompt template '${templateId}' (${url})`,
					);
				}

				interface PromptResponse {
					data: { id: string; template: string; variables: string[] };
					error?: null;
				}

				const result: PromptResponse = (await rsp.json()) as PromptResponse;
				if (result.error != null) {
					throw new Error(`Failed to get prompt template '${templateId}' (${url}). ${String(result.error)}`);
				}

				return {
					id: result.data.id as PromptTemplateId<T>,
					template: result.data.template,
					variables: result.data.variables as (keyof PromptTemplateContext<T>)[],
				} satisfies PromptTemplate<T>;
			} catch (ex) {
				cancellable.invalidate();
				if (!(ex instanceof AuthenticationRequiredError)) {
					debugger;
					scope?.error(ex, String(ex));
				}
				return template;
			}
		});
	}

	async reset(options?: { all?: boolean; silent?: boolean }): Promise<void> {
		let { _provider: provider } = this;
		if (provider == null) {
			// If we have no provider, try to get the current model (which will load the provider)
			await this.getModel({ silent: true });
			provider = this._provider;
		}

		const resetCurrent: MessageItem = { title: l10n.t('Reset Current') };
		const resetAll: MessageItem = { title: l10n.t('Reset All') };
		const cancel: MessageItem = { title: l10n.t('Cancel'), isCloseAffordance: true };

		let result;
		if (options?.all) {
			result = resetAll;
		} else if (provider == null) {
			result = await window.showInformationMessage(
				l10n.t('Do you want to reset all of the stored AI keys?'),
				{ modal: true },
				resetAll,
				cancel,
			);
		} else {
			result = await window.showInformationMessage(
				l10n.t(
					'Do you want to reset the stored key for the current provider ({0}) or reset all of the stored AI keys?',
					provider.name,
				),
				{ modal: true },
				resetCurrent,
				resetAll,
				cancel,
			);
		}

		if (provider != null && result === resetCurrent) {
			await this.resetProviderKey(provider.id);
		} else if (result === resetAll) {
			const keys = [];
			for (const providerId of supportedAIProviders.keys()) {
				const key = await this.container.storage.getSecret(`gitlens.${providerId}.key`);
				if (key != null) {
					keys.push(key);
				}

				await this.resetProviderKey(providerId, true);
			}

			// A blanket wipe (e.g. `Reset Stored Data > Everything`) must not put every key it just
			// deleted onto the clipboard — that's only a convenience for an explicit key reset.
			if (!options?.silent && keys.length) {
				void env.clipboard.writeText(keys.join('\n'));
				void window.showInformationMessage(
					l10n.t('All stored AI keys have been reset. The configured keys were copied to your clipboard.'),
				);
			}
		} else {
			return;
		}

		// Keys just changed, so drop everything derived from them; all three repopulate lazily.
		// `_pendingBYOKUsage` is deliberately NOT cleared — it holds unreported usage, not cache.
		this._promptTemplates.clear();
		this._modelCache.clear();
		this._providerModelsCache.clear();
		clearResponseFormatRejections();
	}

	/**
	 * Restores every AI model selection to its default: the per-feature choices for composing, reviewing,
	 * and resolving conflicts (stored), plus the global default and each primary provider's model
	 * (settings). Leaves stored keys alone.
	 */
	async resetModels(): Promise<void> {
		// The scoped keys are the only place per-feature models live, and nothing else stores under `ai:`
		await this.container.storage.deleteWithPrefix('ai:scope');

		// The global default, plus the model each primary provider (`gitkraken`, `vscode`) stores separately
		await configuration.clear('ai.model');
		await configuration.clear('ai.gitkraken.model');
		await configuration.clear('ai.vscode.model');

		this._model = undefined;
		this._modelCache.clear();
		this._providerModelsCache.clear();
		clearResponseFormatRejections();

		// Scoped consumers treat any fire as a refresh trigger, so one global-scope fire covers them all
		this._onDidChangeModel.fire({ model: undefined, scope: undefined });
	}

	async resetProviderKey(provider: AIProviders, silent?: boolean): Promise<void> {
		if (!silent) {
			const key = await this.container.storage.getSecret(`gitlens.${provider}.key`);
			if (key) {
				void env.clipboard.writeText(key);
				void window.showInformationMessage(
					l10n.t('The stored AI key has been reset. The configured key was copied to your clipboard.'),
				);
			}
		}
		await this.container.storage.deleteSecret(`gitlens.${provider}.key`);
	}

	supports(provider: AIProviders | string): boolean {
		return supportedAIProviders.has(provider as AIProviders);
	}

	switchModel(source?: Source, options?: { scope?: AIModelScope }): Promise<AIModel | undefined> {
		return this.getModel({ force: true, scope: options?.scope }, source);
	}

	private async showAiAllAccessNotificationIfNeeded(usingGkProvider?: boolean): Promise<void> {
		// Only show during the AI All Access promotion period
		if (!isAiAllAccessPromotionActive()) return;

		// Get current subscription to determine user ID
		const subscription = await this.container.subscription.getSubscription(true);
		const userId = subscription?.account?.id ?? '00000000';

		// Check if notification has already been shown or if user already completed opt-in
		const notificationShown = this.container.storage.get(`gk:promo:${userId}:ai:allAccess:notified`, false);
		const alreadyCompleted = this.container.storage.get(`gk:promo:${userId}:ai:allAccess:dismissed`, false);
		if (notificationShown || alreadyCompleted) return;

		const hasAdvancedOrHigher =
			subscription.plan &&
			(compareSubscriptionPlans(subscription.plan.actual.id, 'advanced') >= 0 ||
				compareSubscriptionPlans(subscription.plan.effective.id, 'advanced') >= 0);

		const body = usingGkProvider
			? l10n.t('All Access Week - now until July 11th!')
			: hasAdvancedOrHigher
				? l10n.t(
						'All Access Week - now until July 11th! Opt in now to get unlimited GitKraken AI until July 11th!',
					)
				: l10n.t(
						'All Access Week - now until July 11th! Opt in now to try all Advanced GitLens features with unlimited GitKraken AI for FREE until July 11th!',
					);
		const detail = hasAdvancedOrHigher
			? l10n.t('Opt in now to get unlimited GitKraken AI until July 11th!')
			: l10n.t(
					'Opt in now to try all Advanced GitLens features with unlimited GitKraken AI for FREE until July 11th!',
				);

		const optInButton: MessageItem = usingGkProvider
			? { title: l10n.t('Opt in for Unlimited AI') }
			: { title: l10n.t('Opt in and Switch to GitKraken AI') };
		const dismissButton: MessageItem = { title: l10n.t('No, Thanks'), isCloseAffordance: true };

		// Show the notification
		const result = await window.showInformationMessage(
			body,
			{ modal: usingGkProvider, detail: detail },
			optInButton,
			dismissButton,
		);

		// Mark notification as shown regardless of user action
		void this.container.storage.store(`gk:promo:${userId}:ai:allAccess:notified`, true);

		// If user clicked the button, trigger the opt-in command
		if (result === optInButton) {
			void this.allAccessOptIn(usingGkProvider);
		}
	}

	private async allAccessOptIn(usingGkProvider?: boolean): Promise<void> {
		const optIn = await this.container.subscription.aiAllAccessOptIn({ source: 'notification' });
		if (optIn && !usingGkProvider && isProviderEnabledByOrg('gitkraken')) {
			const gkProvider = new (
				await loadChunk(() => import(/* webpackChunkName: "ai" */ '@gitlens/ai/providers/gitkrakenProvider.js'))
			).GitKrakenProvider(this.createAIProviderContext('gitkraken'));
			const defaultModel = (await gkProvider.getModels()).find(m => m.default);
			if (defaultModel != null) {
				this._provider = gkProvider;
				this._model = defaultModel;
				if (isPrimaryAIProviderModel(defaultModel)) {
					await configuration.updateEffective('ai.model', 'gitkraken');
					await configuration.updateEffective(`ai.gitkraken.model`, defaultModel.id);
				} else {
					await configuration.updateEffective(
						'ai.model',
						`gitkraken:${defaultModel.id}` as SupportedAIModels,
					);
				}

				this._onDidChangeModel.fire({ model: defaultModel, scope: undefined });
			}
		}
	}
}

function isPrimaryAIProvider(provider: AIProviders): provider is AIPrimaryProviders {
	return supportedAIProviders.get(provider)?.primary === true;
}

function isPrimaryAIProviderModel(model: AIModel): model is AIModel<AIPrimaryProviders, AIProviderAndModel> {
	return isPrimaryAIProvider(model.provider.id);
}

function getPickerTitlesForScope(scope: AIModelScope | undefined): {
	provider: { title: string; placeholder: string; scope: AIModelScope } | undefined;
	model: { title: string; placeholder: string; scope: AIModelScope } | undefined;
} {
	if (scope === 'compose') {
		return {
			provider: {
				title: l10n.t('Select AI Provider for Composing'),
				placeholder: l10n.t('Choose an AI provider for composing'),
				scope: scope,
			},
			model: {
				title: l10n.t('Select AI Model for Composing'),
				placeholder: l10n.t('Choose an AI model for composing'),
				scope: scope,
			},
		};
	}
	if (scope === 'review') {
		return {
			provider: {
				title: l10n.t('Select AI Provider for Reviewing'),
				placeholder: l10n.t('Choose an AI provider for reviewing'),
				scope: scope,
			},
			model: {
				title: l10n.t('Select AI Model for Reviewing'),
				placeholder: l10n.t('Choose an AI model for reviewing'),
				scope: scope,
			},
		};
	}
	if (scope === 'resolve') {
		return {
			provider: {
				title: l10n.t('Select AI Provider for Resolving Conflicts'),
				placeholder: l10n.t('Choose an AI provider for resolving conflicts'),
				scope: scope,
			},
			model: {
				title: l10n.t('Select AI Model for Resolving Conflicts'),
				placeholder: l10n.t('Choose an AI model for resolving conflicts'),
				scope: scope,
			},
		};
	}
	return { provider: undefined, model: undefined };
}

/**
 * Parses the `GET v1/ai-tasks/usage` response body into `AIUsageLimits`, or `undefined` when the body
 * is unusable. The usage record is the envelope's `data`, never the body itself (see
 * `AIUsageResponse`); gk.dev's own `getAiUsage` parses this same endpoint the same way — `error`
 * checked first, then `data`. The spec marks every `AIUsage` field optional, but the three consumed
 * here are required by gk.dev's schema too, so a record missing them is rejected rather than
 * half-rendered. The `organization` pool and `sharedUsed` are the exceptions — supplementary, so each is
 * validated on its own and neither takes the record down with it. Every reject logs why, distinctly per
 * failure mode — see `fetchUsage` on why silence here is unacceptable.
 */
function parseAiUsageResponse(body: unknown, scope: ScopedLogger | undefined): AIUsageLimits | undefined {
	const rsp = body as AIUsageResponse | null;
	if (rsp?.error != null) {
		scope?.error(undefined, `Unable to get AI usage: ${JSON.stringify(rsp.error)}`);
		return undefined;
	}

	if (rsp?.data == null) {
		scope?.error(
			undefined,
			rsp == null
				? 'Unable to get AI usage: empty response'
				: `Unable to get AI usage: unexpected response shape (keys: ${Object.keys(rsp).join(', ')})`,
		);
		return undefined;
	}

	const { limit, used, resetsOn } = rsp.data;
	if (typeof limit !== 'number' || typeof used !== 'number' || typeof resetsOn !== 'string' || !resetsOn) {
		scope?.error(
			undefined,
			`Unable to get AI usage: unexpected response shape (keys: ${Object.keys(rsp.data).join(', ')})`,
		);
		return undefined;
	}

	// `-1` (unlimited) and `0` (no allowance) are the only sentinels the API documents, so anything below
	// `-1` is a shape we don't understand — and one that renders as nonsense ("63K of -2 credits").
	if (limit < -1) {
		scope?.error(undefined, `Unable to get AI usage: unexpected limit (${limit})`);
		return undefined;
	}

	// The `organization` pool rollup is supplementary to the personal figures, so it's validated on its own:
	// a malformed or absent member yields `undefined` for it and leaves the primary record intact.
	let organization: AIUsageLimits['organization'];
	const org = rsp.data.organization;
	if (org != null) {
		const { used: orgUsed, limit: orgLimit } = org as { used?: unknown; limit?: unknown };
		if (typeof orgUsed === 'number' && typeof orgLimit === 'number' && orgLimit >= -1) {
			organization = { used: orgUsed, limit: orgLimit };
		} else {
			scope?.error(undefined, `Unable to get AI usage organization pool: ${JSON.stringify(org)}`);
		}
	}

	// This user's slice of the pool, validated independently of the pool itself — the two arrive as
	// separate members, so one being malformed says nothing about the other, and losing this one only
	// costs the pool bar its split.
	let sharedUsed: number | undefined;
	const shared = rsp.data.sharedUsed;
	if (shared != null) {
		if (typeof shared === 'number' && shared >= 0) {
			sharedUsed = shared;
		} else {
			scope?.error(undefined, `Unable to get AI usage shared usage: ${JSON.stringify(shared)}`);
		}
	}

	scope?.addExitInfo(
		`limit=${limit}, used=${used}, resetsOn=${resetsOn}${
			organization != null ? `, org.limit=${organization.limit}, org.used=${organization.used}` : ''
		}${sharedUsed != null ? `, sharedUsed=${sharedUsed}` : ''}`,
	);
	return {
		limit: limit,
		used: used,
		resetsOn: resetsOn,
		organization: organization,
		sharedUsed: sharedUsed,
	};
}
