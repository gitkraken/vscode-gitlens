import { html } from 'lit';
import type { Placement } from './popup.js';

export type LogicalPlacement =
	| 'inline-start'
	| 'inline-start-start'
	| 'inline-start-end'
	| 'inline-end'
	| 'inline-end-start'
	| 'inline-end-end';

export type OverlayPlacement = Placement | LogicalPlacement;

export function resolvePlacement(placement: OverlayPlacement | undefined, rtl: () => boolean): Placement {
	if (!placement?.startsWith('inline-')) return placement as Placement;

	const [side, align] = placement.slice(7).split('-');
	const physical = (side === 'start') === rtl() ? 'right' : 'left';
	return align != null ? `${physical}-${align as 'start' | 'end'}` : physical;
}

/** Preserve tooltip line breaks while keeping translations and user data as text. */
export function renderOverlayContent(content?: string): unknown {
	if (!content?.includes('\n')) return content;

	return content.split(/(\n\n|\n)/g).map(part => {
		if (part === '\n\n') return html`<hr />`;
		if (part === '\n') return html`<br />`;

		return part;
	});
}
