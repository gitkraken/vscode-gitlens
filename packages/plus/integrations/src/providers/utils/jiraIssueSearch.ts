import type { CollectionMetadata } from '@gitkraken/provider-apis';
import { JIRA_MAX_PROJECT_KEYS_PER_REQUEST } from '@gitkraken/provider-apis';
import type { IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { ProviderReference } from '@gitlens/git/models/remoteProvider.js';
import type { IssueResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { effectiveIssueSort } from '@gitlens/git/utils/issue.utils.js';
import { chunk } from '@gitlens/utils/array.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { fnv1aHash64 } from '@gitlens/utils/hash.js';
import { throwIfCallerContractError, toCollectionScopeFailure } from '../../collectionMetadata.js';
import { IntegrationReadUnavailableError } from '../../errors.js';
import type { ProviderIssueSearchPage } from '../../models/issueReads.js';
import type { GetIssuesOptions, JiraIssuePage, ProviderRepoInput } from '../models.js';
import { toIssueShape, toProviderIssueStates } from '../models.js';
import { mergeCollectionMetadata } from './providerPaging.js';

export type JiraSearchSegment = { resourceId: string; projects: string[] };

export type JiraSearchProject = IssueResourceDescriptor & { resourceId: string };

type JiraSearchCursor = { v: 1; f: string; s: number; c?: string; p: number; skipped?: true };

export function selectJiraSearchResources<T extends IssueResourceDescriptor>(
	providerName: string,
	resources: T[],
	scope: { repos?: readonly ProviderRepoInput[]; org?: string },
): T[] {
	const org = scope.org || undefined;
	const namespaces = new Set(scope.repos?.map(repo => repo.namespace));
	for (const namespace of namespaces) {
		if (org != null && namespace !== org) {
			throw searchUnavailable(providerName, `'${namespace}' is not in '${org}'`);
		}
	}

	return resources.filter(r => (org == null || r.key === org) && (namespaces.size === 0 || namespaces.has(r.key)));
}

export function toJiraSearchSegments(
	projects: readonly JiraSearchProject[],
	repos: readonly ProviderRepoInput[] | undefined,
	projectRef: (project: JiraSearchProject) => string,
): JiraSearchSegment[] {
	const selected = new Map<string, Set<string>>();
	const select = (project: JiraSearchProject): void => {
		let refs = selected.get(project.resourceId);
		if (refs == null) {
			refs = new Set();
			selected.set(project.resourceId, refs);
		}
		refs.add(projectRef(project));
	};

	if (repos?.length) {
		for (const repo of repos) {
			const project = projects.find(p => p.resourceId === repo.namespace && p.key === repo.name);
			if (project != null) {
				select(project);
			}
		}
	} else {
		for (const project of projects) {
			select(project);
		}
	}

	return [...selected].flatMap(([resourceId, refs]) =>
		chunk([...refs], JIRA_MAX_PROJECT_KEYS_PER_REQUEST).map(projectRefs => ({
			resourceId: resourceId,
			projects: projectRefs,
		})),
	);
}

export async function searchJiraIssuesPage(
	provider: ProviderReference,
	segments: readonly JiraSearchSegment[],
	options: {
		connectionId: string;
		accountId: string;
		criteria?: IssueSearchCriteria;
		cursor?: string;
		pageSize?: number;
		metadata?: CollectionMetadata;
		assignee: (resourceId: string) => Promise<string | undefined>;
		fetchPage: (
			segment: JiraSearchSegment,
			cursor: string | undefined,
			options: GetIssuesOptions,
		) => Promise<JiraIssuePage>;
	},
): Promise<ProviderIssueSearchPage> {
	const criteria = options.criteria;
	const relationships = criteria?.relationships ?? [];
	if (relationships.some(r => r !== 'assigned')) {
		throw searchUnavailable(provider.name, `relationships other than 'assigned' are not supported`);
	}

	const sort = effectiveIssueSort(criteria?.sort);
	const text = criteria?.text?.trim() || undefined;
	const fingerprint = fnv1aHash64(
		JSON.stringify([
			provider.id,
			provider.domain,
			options.connectionId,
			options.accountId,
			segments,
			text ?? '',
			criteria?.state ?? 'open',
			sort,
			relationships,
		]),
	);
	const cursor = parseCursor(provider.name, options.cursor, fingerprint, segments.length);
	const pageSize =
		options.pageSize != null && Number.isFinite(options.pageSize) && options.pageSize > 0
			? Math.trunc(options.pageSize)
			: undefined;
	const requestOptions: GetIssuesOptions = {
		search: text,
		states: toProviderIssueStates(criteria?.state),
		sort: sort,
		pageSize: pageSize,
	};
	const assignees = new Map<string, string>();

	let firstFailure: { reason: unknown } | undefined;
	let readPage = false;
	let segmentIndex = cursor?.s ?? 0;
	let segmentCursor = cursor?.c;
	let skipped = cursor?.skipped;
	let metadata = skipped
		? mergeCollectionMetadata(options.metadata, {
				completeness: 'partial',
				failures: [
					{
						kind: 'provider',
						message: 'An earlier Jira search request failed and its results were skipped.',
					},
				],
			})
		: options.metadata;
	const page = (cursor?.p ?? 0) + 1;
	for (; segmentIndex < segments.length; segmentIndex++, segmentCursor = undefined) {
		const segment = segments[segmentIndex];
		let result: JiraIssuePage;
		try {
			let assigneeLogins: string[] | undefined;
			if (relationships.length > 0) {
				let assignee = assignees.get(segment.resourceId);
				if (assignee == null) {
					assignee = await options.assignee(segment.resourceId);
					if (assignee == null) {
						throw searchUnavailable(
							provider.name,
							`the current user of '${segment.resourceId}' could not be resolved`,
						);
					}

					assignees.set(segment.resourceId, assignee);
				}
				assigneeLogins = [assignee];
			}

			result = await options.fetchPage(segment, segmentCursor, {
				...requestOptions,
				assigneeLogins: assigneeLogins,
			});
			if (result == null) throw searchUnavailable(provider.name, 'the issue search returned no page');
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			throwIfCallerContractError(ex);
			firstFailure ??= { reason: ex };
			skipped = true;
			metadata = mergeCollectionMetadata(metadata, {
				completeness: 'partial',
				failures: [toCollectionScopeFailure({ providerId: provider.id, resourceId: segment.resourceId }, ex)],
			});
			continue;
		}
		readPage = true;

		metadata = mergeCollectionMetadata(metadata, result.metadata);
		const values = result.data
			.map(issue => toIssueShape(issue, provider, { projection: 'search' }))
			.filter((issue): issue is IssueShape => issue != null);
		const nextCursor = result.hasMore ? result.nextCursor : undefined;
		if (result.hasMore && (nextCursor == null || nextCursor === segmentCursor)) {
			throw searchUnavailable(provider.name, 'the issue search returned no advancing continuation');
		}

		const next =
			nextCursor != null
				? { s: segmentIndex, c: nextCursor }
				: segmentIndex + 1 < segments.length
					? { s: segmentIndex + 1, c: undefined }
					: undefined;
		if (values.length === 0 && next != null && nextCursor == null) continue;

		return {
			values: values,
			truncated: false,
			hasMore: next != null,
			cursor:
				next != null
					? toCursor({ v: 1, f: fingerprint, s: next.s, c: next.c, p: page, skipped: skipped })
					: undefined,
			page: page,
			metadata: metadata,
		};
	}

	if (!readPage && firstFailure != null) throw firstFailure.reason;

	return { values: [], truncated: false, hasMore: false, page: page, metadata: metadata };
}

function toCursor(cursor: JiraSearchCursor): string {
	return JSON.stringify(cursor);
}

function parseCursor(
	providerName: string,
	value: string | undefined,
	fingerprint: string,
	segmentCount: number,
): JiraSearchCursor | undefined {
	if (value == null || value === '' || value === '{}') return undefined;

	let cursor: Partial<JiraSearchCursor> | undefined;
	try {
		cursor = JSON.parse(value) as Partial<JiraSearchCursor>;
	} catch {
		cursor = undefined;
	}
	if (
		cursor?.v !== 1 ||
		typeof cursor.s !== 'number' ||
		!Number.isSafeInteger(cursor.s) ||
		cursor.s < 0 ||
		typeof cursor.p !== 'number' ||
		!Number.isSafeInteger(cursor.p) ||
		cursor.p < 1 ||
		cursor.p >= Number.MAX_SAFE_INTEGER ||
		(cursor.skipped !== undefined && cursor.skipped !== true) ||
		(cursor.c != null && typeof cursor.c !== 'string')
	) {
		throw searchUnavailable(providerName, 'the cursor is not a Jira issue search cursor; start again without it');
	}
	if (cursor.f !== fingerprint || cursor.s >= segmentCount) {
		throw searchUnavailable(
			providerName,
			'the cursor belongs to another search, or the visible projects changed; start again without it',
		);
	}

	return cursor as JiraSearchCursor;
}

function searchUnavailable(providerName: string, reason: string): IntegrationReadUnavailableError {
	return new IntegrationReadUnavailableError(providerName, `search refused: ${reason}.`);
}
