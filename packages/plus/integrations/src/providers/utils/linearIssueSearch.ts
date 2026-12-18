import type { CollectionMetadata, GitIssueState } from '@gitkraken/provider-apis';
import type { IssueSearchCriteria, IssueShape, IssueSorting } from '@gitlens/git/models/issue.js';
import type { ProviderReference } from '@gitlens/git/models/remoteProvider.js';
import { effectiveIssueSort } from '@gitlens/git/utils/issue.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { fnv1aHash64 } from '@gitlens/utils/hash.js';
import { throwIfCallerContractError, toCollectionScopeFailure } from '../../collectionMetadata.js';
import type { ProviderIssueSearchPage } from '../../models/issueReads.js';
import type { ProviderApiPagedResult, ProviderIssue } from '../models.js';
import { toIssueShape, toProviderIssueStates } from '../models.js';
import { issueSearchUnavailable, parseIssueSearchCursor, toIssueSearchCursor } from './issueSearchCursor.js';
import { mergeCollectionMetadata } from './providerPaging.js';

export const linearIdentifier = /^([A-Za-z0-9]+)-(\d+)$/;

export type LinearIssueSearchFilter = {
	teams: string[];
	projects?: string[];
	assignees?: string[];
	states?: GitIssueState[];
	search?: string[];
};

type LinearSearchCursorState = { c: string; x?: string; skipped?: true };

function isCursorState(state: unknown): state is LinearSearchCursorState {
	if (state == null || typeof state !== 'object') return false;

	const { c, x, skipped } = state as Partial<LinearSearchCursorState>;
	return (
		typeof c === 'string' &&
		c.length > 0 &&
		(x === undefined || typeof x === 'string') &&
		(skipped === undefined || skipped === true)
	);
}

export function parseLinearIssueSearchText(
	text: string | undefined,
	organizationUrl: string,
): { terms?: string[]; identifier?: string } {
	const trimmed = text?.trim();
	if (!trimmed) return {};

	const prefix = `${organizationUrl.replace(/\/+$/, '')}/issue/`;
	if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
		const identifier = /^[^/?#]+/.exec(trimmed.slice(prefix.length))?.[0];
		if (identifier != null && linearIdentifier.test(identifier)) return { identifier: identifier };
	}

	const terms = trimmed.split(/\s+/);
	return linearIdentifier.test(trimmed) ? { terms: terms, identifier: trimmed } : { terms: terms };
}

export async function searchLinearIssuesPage(
	provider: ProviderReference,
	options: {
		connectionId: string;
		accountId: string;
		organizationUrl: string;
		teams: readonly { id: string; key: string }[];
		linearProjects?: readonly string[];
		criteria?: IssueSearchCriteria;
		cursor?: string;
		metadata?: CollectionMetadata;
		viewerId: () => Promise<string | undefined>;
		getIssue: (identifier: string) => Promise<ProviderIssue | undefined>;
		fetchPage: (
			filter: LinearIssueSearchFilter,
			cursor: string | undefined,
			sort: IssueSorting,
		) => Promise<ProviderApiPagedResult<ProviderIssue>>;
	},
): Promise<ProviderIssueSearchPage> {
	const criteria = options.criteria;
	const relationships = criteria?.relationships ?? [];
	if (relationships.some(r => r !== 'assigned')) {
		throw issueSearchUnavailable(provider.name, `relationships other than 'assigned' are not supported`);
	}

	const sort = effectiveIssueSort(criteria?.sort);
	const state = criteria?.state ?? 'open';
	const projects = options.linearProjects?.length ? [...new Set(options.linearProjects)].sort() : undefined;
	const teamIds = options.teams.map(team => team.id).sort();
	const { terms, identifier } = parseLinearIssueSearchText(criteria?.text, options.organizationUrl);
	const fingerprint = fnv1aHash64(
		JSON.stringify([
			provider.id,
			options.connectionId,
			options.accountId,
			teamIds,
			projects ?? [],
			terms ?? [],
			identifier ?? '',
			state,
			sort,
			relationships,
		]),
	);
	const cursor = parseIssueSearchCursor(provider.name, options.cursor, fingerprint, isCursorState);
	const page = (cursor?.page ?? 0) + 1;
	let skipped = cursor?.state.skipped;
	let metadata = skipped
		? mergeCollectionMetadata(options.metadata, {
				completeness: 'partial',
				failures: [{ kind: 'provider', message: 'An earlier Linear issue lookup failed and was skipped.' }],
			})
		: options.metadata;
	const empty: ProviderIssueSearchPage = {
		values: [],
		truncated: false,
		hasMore: false,
		page: page,
		metadata: metadata,
	};
	if (teamIds.length === 0) return empty;

	let viewerId: string | undefined;
	if (relationships.length > 0) {
		viewerId = await options.viewerId();
		if (viewerId == null) throw issueSearchUnavailable(provider.name, 'the current user could not be resolved');
	}

	let exact: IssueShape | undefined;
	if (cursor == null && identifier != null) {
		let issue: ProviderIssue | undefined;
		try {
			issue = await options.getIssue(identifier);
		} catch (ex) {
			if (terms == null || isCancellationError(ex)) throw ex;

			throwIfCallerContractError(ex);
			skipped = true;
			metadata = mergeCollectionMetadata(metadata, {
				completeness: 'partial',
				failures: [toCollectionScopeFailure({ providerId: provider.id }, ex)],
			});
		}
		const shape = issue != null ? toIssueShape(issue, provider, { projection: 'search' }) : undefined;
		const separator = shape?.id.lastIndexOf('-') ?? -1;
		const teamKey = separator > 0 ? shape!.id.slice(0, separator) : undefined;
		if (
			shape != null &&
			options.teams.some(team => team.key === teamKey) &&
			(state === 'all' || shape.closed === (state === 'closed')) &&
			(viewerId == null || shape.assignees.some(a => a.id === viewerId)) &&
			(projects == null || (shape.project?.id != null && projects.includes(shape.project.id)))
		) {
			exact = shape;
		}
	}
	if (terms == null && identifier != null) return exact != null ? { ...empty, values: [exact] } : empty;

	let result: ProviderApiPagedResult<ProviderIssue>;
	try {
		result = await options.fetchPage(
			{
				teams: teamIds,
				...(projects != null ? { projects: projects } : {}),
				...(viewerId != null ? { assignees: [viewerId] } : {}),
				states: toProviderIssueStates(state),
				...(terms != null ? { search: terms } : {}),
			},
			cursor?.state.c,
			sort,
		);
	} catch (ex) {
		if (exact == null || isCancellationError(ex)) throw ex;

		throwIfCallerContractError(ex);
		return {
			...empty,
			values: [exact],
			metadata: mergeCollectionMetadata(metadata, {
				completeness: 'partial',
				failures: [toCollectionScopeFailure({ providerId: provider.id }, ex)],
			}),
		};
	}

	const exactId = exact?.id ?? cursor?.state.x;
	const values = result.values
		.map(issue => toIssueShape(issue, provider, { projection: 'search' }))
		.filter((issue): issue is IssueShape => issue != null && issue.id !== exactId);
	if (exact != null) {
		values.unshift(exact);
	}

	const nextCursor = result.paging?.more ? result.paging.cursor : undefined;
	const stalled = result.paging?.more === true && (!nextCursor || nextCursor === cursor?.state.c);
	return {
		values: values,
		truncated: stalled || result.paging?.truncated === true,
		hasMore: nextCursor != null && !stalled,
		cursor:
			nextCursor != null && !stalled
				? toIssueSearchCursor<LinearSearchCursorState>(fingerprint, page, {
						c: nextCursor,
						...(exactId != null ? { x: exactId } : {}),
						...(skipped ? { skipped: true } : {}),
					})
				: undefined,
		page: page,
		metadata: mergeCollectionMetadata(metadata, result.metadata),
	};
}
