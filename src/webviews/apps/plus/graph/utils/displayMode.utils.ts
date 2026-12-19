import type { GraphComponentConfig, GraphDisplayMode, GraphHealthTab } from '../../../../plus/graph/protocol.js';
import { graphHealthTabs } from '../../../../plus/graph/protocol.js';

export function isRepositoryHealthAvailable(
	config: Pick<GraphComponentConfig, 'gitHealthAvailable' | 'branchCleanupAvailable'> | undefined,
): boolean {
	return config?.gitHealthAvailable === true || config?.branchCleanupAvailable === true;
}

export function getEffectiveDisplayMode(
	displayMode: GraphDisplayMode | undefined,
	healthAvailable: boolean | undefined,
): GraphDisplayMode {
	const mode = displayMode ?? 'graph';
	return mode === 'health' && healthAvailable !== true ? 'graph' : mode;
}

export function shouldLeaveHealthDisplayMode(
	displayMode: GraphDisplayMode | undefined,
	config: Pick<GraphComponentConfig, 'gitHealthAvailable' | 'branchCleanupAvailable'> | undefined,
): boolean {
	return displayMode === 'health' && config != null && !isRepositoryHealthAvailable(config);
}

export function getAvailableHealthTabs(
	config: Pick<GraphComponentConfig, 'gitHealthAvailable' | 'branchCleanupAvailable'> | undefined,
): GraphHealthTab[] {
	return graphHealthTabs.filter(tab => {
		switch (tab) {
			case 'overview':
				return true;
			case 'branches':
				return config?.branchCleanupAvailable === true;
			case 'optimizations':
				return config?.gitHealthAvailable === true;
		}
	});
}

export function getEffectiveHealthTab(
	healthTab: GraphHealthTab | undefined,
	config: Pick<GraphComponentConfig, 'gitHealthAvailable' | 'branchCleanupAvailable'> | undefined,
): GraphHealthTab {
	const tab = healthTab ?? 'overview';
	return getAvailableHealthTabs(config).includes(tab) ? tab : 'overview';
}

export function getHealthOverviewPrimaryTab(
	cleanupCount: number | undefined,
	suggestedCount: number | undefined,
): Extract<GraphHealthTab, 'branches' | 'optimizations'> | undefined {
	if (cleanupCount != null && cleanupCount > 0) return 'branches';
	if (suggestedCount != null && suggestedCount > 0) return 'optimizations';

	return undefined;
}
