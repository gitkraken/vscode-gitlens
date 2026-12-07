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
