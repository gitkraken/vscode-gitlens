import type { AIProviderResponse } from '@gitlens/ai/models/provider.js';
import type { AiTokenUsage } from './compose/types.js';

export function mapUsage(response: AIProviderResponse<void>): AiTokenUsage | undefined {
	const usage = response.usage;
	if (!usage) return undefined;
	return {
		inputTokens: usage.promptTokens ?? 0,
		outputTokens: usage.completionTokens ?? 0,
		...(usage.cacheReadTokens != null ? { cacheReadTokens: usage.cacheReadTokens } : undefined),
		...(usage.cacheWriteTokens != null ? { cacheWriteTokens: usage.cacheWriteTokens } : undefined),
		...(usage.reasoningTokens != null ? { reasoningTokens: usage.reasoningTokens } : undefined),
		...(usage.cost != null ? { cost: usage.cost } : undefined),
	};
}
