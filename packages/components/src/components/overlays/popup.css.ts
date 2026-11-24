import type { CSSResult } from 'lit';
import { css } from 'lit';

export const popupStyles: CSSResult = css`
	:where(.popup-base) {
		--popup-border-width: 0px;
		--arrow-base-offset: var(--popup-border-width);
		--arrow-size-diagonal: calc((var(--arrow-size) + var(--arrow-base-offset)) * 0.7071);
		--arrow-size-div: calc(var(--arrow-size-diagonal) * 2);
		--arrow-clipping-corner: calc(var(--arrow-base-offset) * 1.4142);

		display: contents;
	}

	.popup {
		position: fixed;
		max-width: var(--auto-size-available-width, none);
		max-height: var(--auto-size-available-height, none);
		isolation: isolate;
	}

	:where(.popup) {
		inset: unset;
		width: unset;
		height: unset;
		padding: unset;
		margin: unset;
		overflow: unset;
		color: unset;
		background: unset;
		border: unset;
	}

	.popup:not(.popup--active) {
		display: none;
	}

	.popup-base:not([data-current-placement]) .popup {
		visibility: hidden;
	}

	.popup__arrow {
		position: absolute;
		z-index: 3;
		width: var(--arrow-size-div);
		height: var(--arrow-size-div);
		background: var(--arrow-color);
		clip-path: polygon(
			var(--arrow-clipping-corner) 100%,
			var(--arrow-base-offset) calc(100% - var(--arrow-base-offset)),
			calc(var(--arrow-base-offset) - 2px) calc(100% - var(--arrow-base-offset)),
			calc(100% - var(--arrow-base-offset)) calc(var(--arrow-base-offset) - 2px),
			calc(100% - var(--arrow-base-offset)) var(--arrow-base-offset),
			100% var(--arrow-clipping-corner),
			100% 100%
		);
		rotate: 45deg;
	}

	.popup-base[data-current-placement|='left'] .popup__arrow {
		rotate: -45deg;
	}

	.popup-base[data-current-placement|='right'] .popup__arrow {
		rotate: 135deg;
	}

	.popup-base[data-current-placement|='bottom'] .popup__arrow {
		rotate: 225deg;
	}

	.popup__hover-bridge {
		position: fixed;
		inset: 0;
		z-index: 899;
		clip-path: polygon(
			var(--hover-bridge-top-left-x, 0) var(--hover-bridge-top-left-y, 0),
			var(--hover-bridge-top-right-x, 0) var(--hover-bridge-top-right-y, 0),
			var(--hover-bridge-bottom-right-x, 0) var(--hover-bridge-bottom-right-y, 0),
			var(--hover-bridge-bottom-left-x, 0) var(--hover-bridge-bottom-left-y, 0)
		);
	}

	.popup__hover-bridge:not(.popup__hover-bridge--visible) {
		display: none;
	}
`;
