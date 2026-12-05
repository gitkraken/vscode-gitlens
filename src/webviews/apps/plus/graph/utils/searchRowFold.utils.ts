export const searchFieldFoldThreshold = 280;

// KEEP: measure every width unshrunk and non-compact, or the fold flaps between states
export interface SearchRowWidths {
	readonly available: number;
	readonly gaps: number;
	readonly others: number;
	readonly layoutButton: number;
	readonly quickToggles: number;
	readonly searchBoxMin: number;
	readonly resultControls: number;
}

export function resolveSearchRowFold(
	widths: SearchRowWidths,
	resultsShowing: boolean,
): { folded: boolean; compact: boolean } {
	const searchBoxSpace = widths.available - widths.gaps - widths.others - widths.layoutButton;
	const field = searchBoxSpace - widths.quickToggles - widths.resultControls;
	const folded = field < searchFieldFoldThreshold;

	return { folded: folded, compact: folded && resultsShowing && searchBoxSpace < widths.searchBoxMin };
}
