import type { CommitGraphRefsExtension } from '../profile.js';
import {
	createRefAdornmentProvider,
	renderAssociatedItemTooltipCard,
	renderIssueTooltipCard,
	renderPullRequestTooltipCard,
	renderRefPill,
	toParsedRefs,
} from './refs/adornmentProvider.js';

export { refPillKey } from './refs/pills.js';

export const refsExtension: CommitGraphRefsExtension = Object.freeze({
	createProvider: createRefAdornmentProvider,
	toParsedRefs: toParsedRefs,
	renderPill: renderRefPill,
	renderPullRequestTooltip: renderPullRequestTooltipCard,
	renderIssueTooltip: renderIssueTooltipCard,
	renderAssociatedItemTooltip: renderAssociatedItemTooltipCard,
});
