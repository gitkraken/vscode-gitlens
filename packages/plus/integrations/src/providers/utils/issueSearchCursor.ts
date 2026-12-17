import { IntegrationReadUnavailableError } from '../../errors.js';

type IssueSearchCursor<T> = { v: 1; f: string; p: number; s: T };

export function issueSearchUnavailable(providerName: string, reason: string): IntegrationReadUnavailableError {
	return new IntegrationReadUnavailableError(providerName, `search refused: ${reason}.`);
}

export function toIssueSearchCursor<T>(fingerprint: string, page: number, state: T): string {
	return JSON.stringify({ v: 1, f: fingerprint, p: page, s: state } satisfies IssueSearchCursor<T>);
}

export function parseIssueSearchCursor<T>(
	providerName: string,
	value: string | undefined,
	fingerprint: string,
	isState: (state: unknown) => state is T,
): { page: number; state: T } | undefined {
	if (value == null || value === '' || value === '{}') return undefined;

	let cursor: Partial<IssueSearchCursor<unknown>> | undefined;
	try {
		cursor = JSON.parse(value) as Partial<IssueSearchCursor<unknown>>;
	} catch {
		cursor = undefined;
	}
	if (
		cursor?.v !== 1 ||
		typeof cursor.p !== 'number' ||
		!Number.isSafeInteger(cursor.p) ||
		cursor.p < 1 ||
		cursor.p >= Number.MAX_SAFE_INTEGER ||
		!isState(cursor.s)
	) {
		throw issueSearchUnavailable(
			providerName,
			`the cursor is not a ${providerName} issue search cursor; start again without it`,
		);
	}
	if (cursor.f !== fingerprint) {
		throw issueSearchUnavailable(
			providerName,
			'the cursor belongs to another search, or the visible scope changed; start again without it',
		);
	}

	return { page: cursor.p, state: cursor.s };
}
