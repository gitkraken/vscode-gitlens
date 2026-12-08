import * as l10n from '@gitkraken/commit-graph/l10n.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import type { LaneCollapseChipContext } from './adornmentProvider.js';

export function describeLaneFold(ctx: LaneCollapseChipContext): string {
	const hidden = ctx.hiddenCount;
	if (ctx.isCollapsed) {
		return ctx.branchHint != null
			? formatPlural(
					l10n.t(
						'{0, plural, one{lane collapsed: {0} commit hidden in {1}} other{lane collapsed: {0} commits hidden in {1}}}',
					),
					[hidden, ctx.branchHint],
				)
			: formatPlural(
					l10n.t(
						'{0, plural, one{lane collapsed: {0} commit hidden} other{lane collapsed: {0} commits hidden}}',
					),
					[hidden],
				);
	}

	return ctx.branchHint != null
		? formatPlural(
				l10n.t(
					'{0, plural, one{lane expanded: {0} commit from {1} can be folded} other{lane expanded: {0} commits from {1} can be folded}}',
				),
				[hidden, ctx.branchHint],
			)
		: formatPlural(
				l10n.t(
					'{0, plural, one{lane expanded: {0} commit can be folded} other{lane expanded: {0} commits can be folded}}',
				),
				[hidden],
			);
}

export function formatLaneFoldTooltip(ctx: LaneCollapseChipContext): string {
	const hidden = ctx.hiddenCount;
	return ctx.isCollapsed
		? ctx.branchHint != null
			? formatPlural(
					l10n.t(
						'{0, plural, one{Click to expand {0} hidden commit from {1}} other{Click to expand {0} hidden commits from {1}}}',
					),
					[hidden, ctx.branchHint],
				)
			: formatPlural(
					l10n.t(
						'{0, plural, one{Click to expand {0} hidden commit} other{Click to expand {0} hidden commits}}',
					),
					[hidden],
				)
		: ctx.branchHint != null
			? formatPlural(
					l10n.t('{0, plural, one{Click to fold {0} commit in {1}} other{Click to fold {0} commits in {1}}}'),
					[hidden, ctx.branchHint],
				)
			: formatPlural(
					l10n.t(
						'{0, plural, one{Click to fold {0} commit in this lane} other{Click to fold {0} commits in this lane}}',
					),
					[hidden],
				);
}

export function formatLaneFoldAriaLabel(ctx: LaneCollapseChipContext): string {
	const hidden = ctx.hiddenCount;
	return ctx.isCollapsed
		? ctx.branchHint != null
			? formatPlural(
					l10n.t(
						'{1, plural, one{Expand collapsed lane {0} ({1} commit hidden)} other{Expand collapsed lane {0} ({1} commits hidden)}}',
					),
					[ctx.branchHint, hidden],
				)
			: formatPlural(
					l10n.t(
						'{0, plural, one{Expand collapsed lane ({0} commit hidden)} other{Expand collapsed lane ({0} commits hidden)}}',
					),
					[hidden],
				)
		: ctx.branchHint != null
			? formatPlural(l10n.t('{1, plural, one{Fold lane {0} ({1} commit)} other{Fold lane {0} ({1} commits)}}'), [
					ctx.branchHint,
					hidden,
				])
			: formatPlural(l10n.t('{0, plural, one{Fold lane ({0} commit)} other{Fold lane ({0} commits)}}'), [hidden]);
}
