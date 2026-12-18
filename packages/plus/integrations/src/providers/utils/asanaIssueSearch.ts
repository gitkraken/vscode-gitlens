import type { CollectionMetadata, CollectionScopeFailureKind } from '@gitkraken/provider-apis';
import type { IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { ProviderReference } from '@gitlens/git/models/remoteProvider.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { fnv1aHash64 } from '@gitlens/utils/hash.js';
import { throwIfCallerContractError, toCollectionScopeFailure } from '../../collectionMetadata.js';
import type { ProviderIssueSearchPage } from '../../models/issueReads.js';
import { parseAsanaTaskReference } from '../asanaTaskWrites.js';
import type { ProviderAsanaIssueSearchInput, ProviderAsanaIssueSearchPage, ProviderIssue } from '../models.js';
import { issueSearchUnavailable, parseIssueSearchCursor, toIssueSearchCursor } from './issueSearchCursor.js';
import { mergeCollectionMetadata } from './providerPaging.js';

export type AsanaSearchSegment = { workspaceId: string; projectIds?: string[] };

type AsanaSearchCursorState = {
	s: number;
	a?: string;
	t?: number;
	g?: string[];
	x?: string;
	incomplete?: string[];
	failed?: [segment: number, kind: CollectionScopeFailureKind][];
	skipped?: true;
};

const failureKinds: readonly string[] = [
	'authentication',
	'rate-limit',
	'not-found',
	'network',
	'provider',
	'unknown',
] satisfies CollectionScopeFailureKind[];

function isCursorState(state: unknown): state is AsanaSearchCursorState {
	if (state == null || typeof state !== 'object') return false;

	const { s, a, t, g, x, incomplete, failed, skipped } = state as Partial<AsanaSearchCursorState>;
	const isStrings = (value: unknown) => Array.isArray(value) && value.every(v => typeof v === 'string');
	return (
		typeof s === 'number' &&
		Number.isSafeInteger(s) &&
		s >= 0 &&
		(a === undefined
			? t === undefined && g === undefined
			: typeof a === 'string' && typeof t === 'number' && Number.isSafeInteger(t) && isStrings(g)) &&
		(x === undefined || typeof x === 'string') &&
		(incomplete === undefined || isStrings(incomplete)) &&
		(failed === undefined ||
			(Array.isArray(failed) &&
				failed.every(
					(entry: unknown) =>
						Array.isArray(entry) &&
						entry.length === 2 &&
						Number.isSafeInteger(entry[0]) &&
						entry[0] >= 0 &&
						entry[0] < s &&
						failureKinds.includes(entry[1]),
				))) &&
		(skipped === undefined || skipped === true)
	);
}

// SEE: https://developers.asana.com/reference/searchtasksforworkspace has no cursor and leaves `created_at.after`
// inclusiveness and tie order unspecified, hence the bound a millisecond early and the dedupe by gid.
export async function searchAsanaIssuesPage(
	provider: ProviderReference,
	segments: readonly AsanaSearchSegment[],
	options: {
		connectionId: string;
		accountId: string;
		criteria?: IssueSearchCriteria;
		cursor?: string;
		metadata?: CollectionMetadata;
		assignee: () => Promise<string | undefined>;
		getIssue: (taskId: string) => Promise<ProviderIssue | undefined>;
		searchPage: (input: ProviderAsanaIssueSearchInput) => Promise<ProviderAsanaIssueSearchPage>;
		toShape: (issue: ProviderIssue, segment: AsanaSearchSegment) => IssueShape | undefined;
	},
): Promise<ProviderIssueSearchPage> {
	const criteria = options.criteria;
	const relationships = criteria?.relationships ?? [];
	if (relationships.some(r => r !== 'assigned')) {
		throw issueSearchUnavailable(provider.name, `relationships other than 'assigned' are not supported`);
	}
	if (criteria?.sort != null) throw issueSearchUnavailable(provider.name, 'a sort is not supported');

	const text = criteria?.text?.trim();
	if (!text) throw issueSearchUnavailable(provider.name, 'text is required');

	const state = criteria?.state ?? 'open';
	const fingerprint = fnv1aHash64(
		JSON.stringify([provider.id, options.connectionId, options.accountId, segments, text, state, relationships]),
	);
	const cursor = parseIssueSearchCursor(provider.name, options.cursor, fingerprint, isCursorState);
	if (cursor != null && cursor.state.s >= segments.length) {
		throw issueSearchUnavailable(provider.name, 'the visible workspaces changed; start again without the cursor');
	}

	const page = (cursor?.page ?? 0) + 1;
	const incomplete = new Set(cursor?.state.incomplete);
	let skipped = cursor?.state.skipped;
	const failed = [...(cursor?.state.failed ?? [])];
	let metadata = options.metadata;
	for (const [segment, kind] of failed) {
		metadata = mergeCollectionMetadata(metadata, {
			completeness: 'partial',
			failures: [
				{
					kind: kind,
					scope: { providerId: provider.id, resourceId: segments[segment].workspaceId },
					message: 'An earlier Asana search request for this workspace failed and was skipped.',
				},
			],
		});
	}
	for (const workspaceId of incomplete) {
		metadata = mergeCollectionMetadata(metadata, incompleteWorkspace(provider, workspaceId));
	}
	if (skipped) {
		metadata = mergeCollectionMetadata(metadata, {
			completeness: 'partial',
			failures: [{ kind: 'provider', message: 'An earlier Asana task lookup failed and was skipped.' }],
		});
	}
	const done = (values: IssueShape[]): ProviderIssueSearchPage => ({
		values: values,
		truncated: false,
		hasMore: false,
		page: page,
		metadata: metadata,
	});
	if (segments.length === 0) return done([]);

	let assignee: string | undefined;
	if (relationships.length > 0) {
		assignee = await options.assignee();
		if (assignee == null) throw issueSearchUnavailable(provider.name, 'the current user could not be resolved');
	}

	const reference = parseAsanaTaskReference(text);
	const exactOnly = reference != null && reference.taskId !== text;
	let exact: IssueShape | undefined;
	if (cursor == null && reference != null) {
		let issue: ProviderIssue | undefined;
		try {
			issue = await options.getIssue(reference.taskId);
		} catch (ex) {
			if (exactOnly || isCancellationError(ex)) throw ex;

			throwIfCallerContractError(ex);
			skipped = true;
			metadata = mergeCollectionMetadata(metadata, {
				completeness: 'partial',
				failures: [toCollectionScopeFailure({ providerId: provider.id }, ex)],
			});
		}
		const segment = issue != null ? segments.find(s => s.workspaceId === issue.workspaceId) : undefined;
		if (
			issue != null &&
			segment != null &&
			(segment.projectIds == null ||
				issue.projectMemberships?.some(m => segment.projectIds!.includes(m.project.id)) === true) &&
			(state === 'all' || (issue.closedDate != null) === (state === 'closed')) &&
			(assignee == null || issue.assignees.some(a => a.id === assignee))
		) {
			exact = options.toShape(issue, segment);
		}
	}
	if (exactOnly) return done(exact != null ? [exact] : []);

	const exactId = exact?.id ?? cursor?.state.x;
	let firstFailure: { reason: unknown } | undefined;
	let readPage = false;
	let continuation = cursor?.state.a != null ? cursor.state : undefined;
	for (let index = cursor?.state.s ?? 0; index < segments.length; index++, continuation = undefined) {
		const segment = segments[index];
		let result: ProviderAsanaIssueSearchPage;
		try {
			result = await options.searchPage({
				workspaceId: segment.workspaceId,
				text: text,
				...(segment.projectIds != null ? { projectIds: segment.projectIds } : {}),
				...(assignee != null ? { assigneeIds: [assignee] } : {}),
				...(state !== 'all' ? { completed: state === 'closed' } : {}),
				...(continuation != null ? { createdAfter: continuation.a } : {}),
			});
		} catch (ex) {
			if (isCancellationError(ex)) throw ex;

			throwIfCallerContractError(ex);
			firstFailure ??= { reason: ex };
			const failure = toCollectionScopeFailure({ providerId: provider.id, resourceId: segment.workspaceId }, ex);
			failed.push([index, failure.kind]);
			metadata = mergeCollectionMetadata(metadata, { completeness: 'partial', failures: [failure] });
			continue;
		}
		readPage = true;

		const served = new Set(continuation?.g);
		const lowerBound = continuation?.a != null ? Date.parse(continuation.a) : undefined;
		const values: IssueShape[] = [];
		const times = new Map<string, number>();
		let ordered = true;
		let last: number | undefined;
		for (const issue of result.data) {
			const created = issue.createdDate?.getTime();
			if (
				created == null ||
				!Number.isFinite(created) ||
				(last != null && created < last) ||
				(lowerBound != null && created < lowerBound)
			) {
				ordered = false;
			} else {
				last = created;
				times.set(issue.id, created);
			}
			if (served.has(issue.id) || issue.id === exactId) continue;

			served.add(issue.id);
			const shape = options.toShape(issue, segment);
			if (shape != null) {
				values.push(shape);
			}
		}

		let next: AsanaSearchCursorState | undefined;
		if (result.isFullPage) {
			if (ordered && last != null && (continuation?.t == null || last > continuation.t)) {
				const bound = last - 1;
				next = {
					s: index,
					a: new Date(bound).toISOString(),
					t: last,
					g: [
						...(continuation?.t != null && continuation.t >= bound ? (continuation.g ?? []) : []),
						...[...times].filter(([, created]) => created >= bound).map(([id]) => id),
					],
				};
			} else {
				incomplete.add(segment.workspaceId);
				metadata = mergeCollectionMetadata(metadata, incompleteWorkspace(provider, segment.workspaceId));
			}
		}
		next ??= index + 1 < segments.length ? { s: index + 1 } : undefined;
		if (exact != null) {
			values.unshift(exact);
			exact = undefined;
		}
		if (values.length === 0 && next != null && next.s !== index) continue;

		return {
			values: values,
			truncated: false,
			hasMore: next != null,
			cursor:
				next != null
					? toIssueSearchCursor<AsanaSearchCursorState>(fingerprint, page, {
							...next,
							...(exactId != null ? { x: exactId } : {}),
							...(incomplete.size > 0 ? { incomplete: [...incomplete] } : {}),
							...(failed.length > 0 ? { failed: failed } : {}),
							...(skipped ? { skipped: true } : {}),
						})
					: undefined,
			page: page,
			metadata: metadata,
		};
	}

	if (!readPage && firstFailure != null && exact == null) throw firstFailure.reason;

	return done(exact != null ? [exact] : []);
}

function incompleteWorkspace(provider: ProviderReference, workspaceId: string): CollectionMetadata {
	return {
		completeness: 'partial',
		omissions: [{ kind: 'pagination-incomplete', scope: { providerId: provider.id, resourceId: workspaceId } }],
	};
}
