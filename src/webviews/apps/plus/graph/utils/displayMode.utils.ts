import type { GraphDisplayMode } from '../../../../plus/graph/protocol.js';

export function getEffectiveDisplayMode(
	displayMode: GraphDisplayMode | undefined,
	gitHealthAvailable: boolean | undefined,
): GraphDisplayMode {
	const mode = displayMode ?? 'graph';
	return mode === 'health' && gitHealthAvailable !== true ? 'graph' : mode;
}
