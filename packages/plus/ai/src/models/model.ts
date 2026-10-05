import type { AIPrimaryProviders, AIProviders, OpenAIProviders } from '../constants.js';

export interface AIModel<Provider extends AIProviders = AIProviders, Model extends string = string> {
	readonly id: Model;
	readonly name: string;
	readonly maxTokens: { readonly input: number; readonly output: number | undefined };
	readonly provider: {
		readonly id: Provider;
		readonly name: string;
	};

	readonly default?: boolean;
	readonly hidden?: boolean;

	readonly temperature?: number | null;

	readonly consumptionRateLabel?: string;

	/** Whether the model supports native structured output (JSON schema); absent means capable
	 *  (new models default on). Populated by dynamic catalogs (GitKraken, OpenRouter) and set to
	 *  false on legacy static-registry entries; provider-wide gaps override the provider hook */
	readonly supportsStructuredOutputs?: boolean;
}

export interface AIModelDescriptor<Provider extends AIProviders = AIProviders, Model extends string = string> {
	readonly provider: Provider;
	readonly model: Model;
}

export type AIActionType =
	| 'explain-changes'
	| 'review-changes'
	| 'review-orient'
	| 'generate-commitMessage'
	| 'generate-stashMessage'
	| 'generate-changelog'
	| `generate-create-${'cloudPatch' | 'pullRequest'}`
	| 'generate-commits'
	// Commit composition from GitKraken Desktop and `gk compose`; the backend prices it separately from
	// `generate-commits`, which GitLens sends for the same feature, compose-tools path included
	| 'compose-changes'
	| 'conflict-resolution'
	| 'generate-searchQuery'
	| 'generate-taskName';

export interface AIProviderDescriptor<T extends AIProviders = AIProviders> {
	readonly id: T;
	readonly name: string;
	readonly primary: T extends AIPrimaryProviders ? true : false;
	readonly requiresAccount: boolean;
	readonly requiresUserKey: boolean;

	readonly type?: never;
}

export interface AIProviderDescriptorWithConfiguration<
	T extends AIProviders = AIProviders,
> extends AIProviderDescriptor<T> {
	readonly configured: boolean;
}

export const openAIModels = <T extends OpenAIProviders>(provider: AIProviderDescriptor<T>): AIModel<T>[] => [
	{
		id: 'gpt-6.1-sol',
		name: 'GPT-6.1 Sol',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		temperature: null, // Sends no temperature, like GPT-5 — `getValidatedTemperature`'s `gpt-5` id check doesn't match GPT-6
	},
	{
		id: 'gpt-6.1-terra',
		name: 'GPT-6.1 Terra',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		temperature: null,
	},
	{
		id: 'gpt-6-astra',
		name: 'GPT-6 Astra',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		temperature: null,
	},
	{
		id: 'gpt-6-sol',
		name: 'GPT-6 Sol',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		temperature: null,
	},
	{
		id: 'gpt-6-luna',
		name: 'GPT-6 Luna',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		temperature: null,
	},
	{
		id: 'gpt-5.6',
		name: 'GPT-5.6 Sol',
		maxTokens: { input: 922000, output: 128000 }, // 1.05M context, but OpenAI caps input at 922k
		provider: provider,
	},
	{
		id: 'gpt-5.6-sol',
		name: 'GPT-5.6 Sol',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.6-terra',
		name: 'GPT-5.6 Terra',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
	},
	{
		id: 'gpt-5.6-luna',
		name: 'GPT-5.6 Luna',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		default: true,
	},
	{
		id: 'gpt-5.5',
		name: 'GPT-5.5',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.5-pro',
		name: 'GPT-5.5 Pro',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.4',
		name: 'GPT-5.4',
		maxTokens: { input: 922000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.4-mini',
		name: 'GPT-5.4 mini',
		maxTokens: { input: 272000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.4-nano',
		name: 'GPT-5.4 nano',
		maxTokens: { input: 272000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.3-codex',
		name: 'GPT-5.3 Codex',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.2',
		name: 'GPT-5.2',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.2-2025-12-11',
		name: 'GPT-5.2 (2025-12-11)',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.1',
		name: 'GPT-5.1',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5.1-2025-11-13',
		name: 'GPT-5.1 (2025-11-13)',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5',
		name: 'GPT-5',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-2025-08-07',
		name: 'GPT-5 (2025-08-07)',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-mini',
		name: 'GPT-5 mini',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-mini-2025-08-07',
		name: 'GPT-5 mini (2025-08-07)',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-nano',
		name: 'GPT-5 nano',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-nano-2025-08-07',
		name: 'GPT-5 nano (2025-08-07)',
		maxTokens: { input: 400000, output: 128000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-pro',
		name: 'GPT-5 Pro',
		maxTokens: { input: 400000, output: 272000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-5-pro-2025-10-06',
		name: 'GPT-5 Pro (2025-10-06)',
		maxTokens: { input: 400000, output: 272000 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1',
		name: 'GPT-4.1',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1-2025-04-14',
		name: 'GPT-4.1 (2025-04-14)',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1-mini',
		name: 'GPT-4.1 mini',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1-mini-2025-04-14',
		name: 'GPT-4.1 mini (2025-04-14)',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1-nano',
		name: 'GPT-4.1 nano',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4.1-nano-2025-04-14',
		name: 'GPT-4.1 nano (2025-04-14)',
		maxTokens: { input: 1047576, output: 32768 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'o4-mini',
		name: 'o4 mini',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o4-mini-2025-04-16',
		name: 'o4 mini (2025-04-16)',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-deep-research',
		name: 'o3 Deep Research',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-deep-research-2025-06-26',
		name: 'o3 Deep Research (2025-06-26)',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3',
		name: 'o3',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-2025-04-16',
		name: 'o3 (2025-04-16)',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-pro',
		name: 'o3 Pro',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-mini',
		name: 'o3 mini',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o3-mini-2025-01-31',
		name: 'o3 mini (2025-01-31)',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o1',
		name: 'o1',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o1-2024-12-17',
		name: 'o1 (2024-12-17)',
		maxTokens: { input: 200000, output: 100000 },
		provider: provider,
		temperature: null,
		hidden: true,
	},
	{
		id: 'o1-preview',
		name: 'o1 preview',
		maxTokens: { input: 128000, output: 32768 },
		provider: provider,
		temperature: null,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'o1-preview-2024-09-12',
		name: 'o1 preview (2024-09-12)',
		maxTokens: { input: 128000, output: 32768 },
		provider: provider,
		temperature: null,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'o1-mini',
		name: 'o1 mini',
		maxTokens: { input: 128000, output: 65536 },
		provider: provider,
		temperature: null,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'o1-mini-2024-09-12',
		name: 'o1 mini (2024-09-12)',
		maxTokens: { input: 128000, output: 65536 },
		provider: provider,
		temperature: null,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4o',
		name: 'GPT-4o',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4o-2024-11-20',
		name: 'GPT-4o (2024-11-20)',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4o-2024-08-06',
		name: 'GPT-4o (2024-08-06)',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4o-2024-05-13',
		name: 'GPT-4o (2024-05-13)',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		// json_schema needs gpt-4o-2024-08-06+ (or o1+); the flagged legacy ids reject it with a 400
		supportsStructuredOutputs: false,
	},
	{
		id: 'chatgpt-4o-latest',
		name: 'GPT-4o',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4o-mini',
		name: 'GPT-4o mini',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4o-mini-2024-07-18',
		name: 'GPT-4o mini (2024-07-18)',
		maxTokens: { input: 128000, output: 16384 },
		provider: provider,
		hidden: true,
	},
	{
		id: 'gpt-4-turbo',
		name: 'GPT-4 Turbo',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-turbo-2024-04-09',
		name: 'GPT-4 Turbo preview (2024-04-09)',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-turbo-preview',
		name: 'GPT-4 Turbo preview',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-0125-preview',
		name: 'GPT-4 0125 preview',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-1106-preview',
		name: 'GPT-4 1106 preview',
		maxTokens: { input: 128000, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4',
		name: 'GPT-4',
		maxTokens: { input: 8192, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-0613',
		name: 'GPT-4 0613',
		maxTokens: { input: 8192, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-32k',
		name: 'GPT-4 32k',
		maxTokens: { input: 32768, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-4-32k-0613',
		name: 'GPT-4 32k 0613',
		maxTokens: { input: 32768, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-3.5-turbo',
		name: 'GPT-3.5 Turbo',
		maxTokens: { input: 16385, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-3.5-turbo-0125',
		name: 'GPT-3.5 Turbo 0125',
		maxTokens: { input: 16385, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-3.5-turbo-1106',
		name: 'GPT-3.5 Turbo 1106',
		maxTokens: { input: 16385, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
	{
		id: 'gpt-3.5-turbo-16k',
		name: 'GPT-3.5 Turbo 16k',
		maxTokens: { input: 16385, output: 4096 },
		provider: provider,
		hidden: true,
		supportsStructuredOutputs: false,
	},
];
