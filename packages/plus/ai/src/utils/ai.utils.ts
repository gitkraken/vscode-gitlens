import type { AIActionType, AIModel } from '../models/model.js';
import type { AIFinishReason } from '../models/provider.js';

/** A tool call's arguments as the object its consumers read them from; anything else counts as no arguments */
export function asToolArgs(value: unknown): Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Whether the model declined to fulfill the request (refused or content-filtered) */
export function didModelDecline(finishReason: AIFinishReason | undefined): boolean {
	return finishReason === 'refusal' || finishReason === 'content_filter';
}

export function getActionName(action: AIActionType): string {
	switch (action) {
		case 'explain-changes':
			return 'Explain Changes';
		case 'review-changes':
			return 'Review Changes';
		case 'review-orient':
			return 'Orient Changes';
		case 'generate-commitMessage':
			return 'Generate Commit Message';
		case 'generate-stashMessage':
			return 'Generate Stash Message';
		case 'generate-changelog':
			return 'Generate Changelog';
		case 'generate-create-cloudPatch':
			return 'Create Cloud Patch Details';
		case 'generate-create-pullRequest':
			return 'Create Pull Request Details';
		case 'generate-commits':
			return 'Generate Commits';
		case 'compose-changes':
			return 'Compose Changes';
		case 'conflict-resolution':
			return 'Resolve Conflicts (Preview)';
		case 'generate-searchQuery':
			return 'Generate Search Query';
		case 'generate-taskName':
			return 'Generate Task Name';
	}
}

/** The action name the GitKraken backend validates and bills requests under. Orient is a depth of the
 *  review feature, so it travels as `review-changes` — the backend knows no finer-grained action, and
 *  Start Review already sends one action for its overview and detail templates. */
export function getBackendActionType(action: AIActionType): AIActionType {
	return action === 'review-orient' ? 'review-changes' : action;
}

export const estimatedCharactersPerToken = 2.8;

export function getValidatedTemperature(
	model: AIModel,
	modelTemperature?: number | null,
	defaultTemperature?: number,
): number | undefined {
	// `temperature: null` on the model is a capability statement, not a default: the model rejects the
	// parameter (reasoning models, Anthropic Opus 4.7+/Sonnet 5, Gemini 3.x) or the catalog can't
	// promise it accepts one (every GitKraken-proxy and OpenRouter model). It therefore has to win over
	// a caller-supplied value — callers merge as `modelOptions?.temperature ?? model.temperature`, and
	// `0 ?? null` is `0`, so an explicit 0 would otherwise defeat the opt-out and be sent anyway.
	// It also covers upstreams the id check below can't see: a proxy model is `openai:gpt-5.6-…`, not
	// `gpt-5.6-…`, so `startsWith` misses it while the upstream still 400s on a non-default value.
	if (model.temperature === null) return undefined;
	if (modelTemperature === null) return undefined;
	// GPT5 doesn't support anything but the default temperature
	if (model.id.startsWith('gpt-5')) return undefined;

	modelTemperature ??= Math.max(0, Math.min(defaultTemperature ?? 0.7, 2));
	return modelTemperature;
}

/**
 * Calculates the reduced max input tokens for retry attempts when context length is exceeded.
 *
 * If `estimatedTokens` is provided, calculates based on the actual overage ratio.
 * Otherwise, uses a hybrid strategy: conservative fixed reduction, then escalating percentages.
 *
 * @param maxInputTokens - Current max input tokens limit
 * @param retryCount - Current retry attempt (1-based, use value after incrementing)
 * @param estimatedTokens - Optional: estimated tokens in the prompt (if known)
 * @returns New max input tokens value
 */
export function isAzureUrl(url: string): boolean {
	return url.includes('.azure.com');
}

export function getReducedMaxInputTokens(maxInputTokens: number, retryCount: number, estimatedTokens?: number): number {
	// If we know the estimated tokens, calculate reduction based on overage
	if (estimatedTokens != null && estimatedTokens > maxInputTokens) {
		const overageRatio = estimatedTokens / maxInputTokens;
		// Target below the limit with some buffer (5-15% below based on retry)
		const bufferPercent = 0.05 + retryCount * 0.05;
		const targetRatio = 1 / overageRatio - bufferPercent;
		return Math.floor(maxInputTokens * Math.max(0.5, targetRatio));
	}

	// Fallback: progressive reduction without knowing exact overage
	switch (retryCount) {
		case 1:
			// Conservative fixed reduction for small overages
			return maxInputTokens - 1000;
		case 2:
			// Moderate percentage-based reduction
			return Math.floor(maxInputTokens * 0.9);
		case 3:
		default:
			// Aggressive percentage-based reduction
			return Math.floor(maxInputTokens * 0.75);
	}
}
