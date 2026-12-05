import { areEqual } from '@gitlens/utils/object.js';
import type { RemotesUrlsConfig } from '../../../../config.js';
import type { SettingsRemotesRequest } from '../../../settings/protocol.js';
import type { RemoteRuleDraft } from '../actions.js';

export type MatcherMode = 'domain' | 'regex';

/** Local editing copy of one row — carries the matcher mode so a toggle to an empty regex/domain sticks. */
export type RemoteDraft = RemoteRuleDraft & { matcherMode: MatcherMode };

/** The 9 schema-required `urls` fields — a `type: Custom` entry with any of these empty is silently dropped by the consumer. */
const requiredUrlFields = [
	'repository',
	'branches',
	'branch',
	'commit',
	'file',
	'fileInBranch',
	'fileInCommit',
	'fileLine',
	'fileRange',
] as const satisfies readonly (keyof RemotesUrlsConfig)[];

/**
 * Whether an already-persisted entry actually resolves in the consumer — it has a
 * matcher, and a `type: Custom` entry also has a complete `urls` block. Mirrors
 * {@link isPersistable} but reads a plain persisted entry (no matcher-mode marker):
 * such an entry carries exactly one of `regex`/`domain`, so either counts as a matcher.
 */
export function isEntryLive(entry: RemoteRuleDraft | undefined): boolean {
	if (entry == null) return false;
	if (!entry.regex && !entry.domain) return false;
	if (entry.type === 'Custom') return urlsComplete(entry.urls);

	return true;
}

/**
 * Index of the first entry deep-equal (key-order-insensitive) to `target`, or -1.
 * Relocates an open draft after an external `settings.json` edit shifts the array,
 * so a later commit can't rewrite the wrong (shifted) entry.
 */
export function findEntryIndex(entries: readonly RemoteRuleDraft[], target: RemoteRuleDraft | undefined): number {
	if (target == null) return -1;

	return entries.findIndex(entry => areEqual(entry, target));
}

/** True once every schema-required `urls` field is non-empty. */
export function urlsComplete(urls: RemotesUrlsConfig | undefined): boolean {
	if (urls == null) return false;

	const record = urls as unknown as Record<string, string | undefined>;
	return requiredUrlFields.every(f => Boolean(record[f]?.trim()));
}

/**
 * Whether a draft would survive the permissive consumer, so it's safe to write:
 * it must have a matcher, and a `type: Custom` entry must also have a complete
 * `urls` block. A non-compiling regex still qualifies (write-and-warn — the
 * consumer skips it safely; the UI flags it).
 */
export function isPersistable(draft: RemoteDraft): boolean {
	const hasMatcher = draft.matcherMode === 'regex' ? Boolean(draft.regex) : Boolean(draft.domain);
	if (!hasMatcher) return false;
	if (draft.type === 'Custom') return urlsComplete(draft.urls);

	return true;
}

/**
 * Projects the editing draft onto the schema-safe entry that gets written: drops the
 * matcher-mode marker, omits the inactive matcher entirely (see `RemoteRuleDraft`),
 * and keeps `urls` only for `type: Custom`.
 */
export function projectEntry(draft: RemoteDraft): RemoteRuleDraft {
	const entry: RemoteRuleDraft = { type: draft.type };
	if (draft.matcherMode === 'regex') {
		if (draft.regex) {
			entry.regex = draft.regex;
		}
	} else if (draft.domain) {
		entry.domain = draft.domain;
	}

	if (draft.name) {
		entry.name = draft.name;
	}
	// The schema default is `https`; only persist an explicit non-default protocol
	if (draft.protocol && draft.protocol !== 'https') {
		entry.protocol = draft.protocol;
	}

	if (draft.ignoreSSLErrors) {
		entry.ignoreSSLErrors = draft.ignoreSSLErrors;
	}

	if (draft.type === 'Custom' && draft.urls != null) {
		entry.urls = draft.urls;
	}

	return entry;
}

export function createRequestedDraft(request: Extract<SettingsRemotesRequest, { kind: 'draft' }>): RemoteDraft {
	const draft: RemoteDraft = { type: request.type, matcherMode: request.regex ? 'regex' : 'domain' };
	if (request.regex) {
		draft.regex = request.regex;
	} else if (request.domain) {
		draft.domain = request.domain;
	}

	if (request.name) {
		draft.name = request.name;
	}

	return draft;
}

export function findRequestedEntryIndex(
	entries: readonly RemoteRuleDraft[],
	request: Extract<SettingsRemotesRequest, { kind: 'reveal' }>,
): number {
	const regex = request.regex;
	const domain = request.domain?.toLowerCase();
	if (!regex && !domain) return -1;

	return entries.findIndex(
		entry => (!regex || entry.regex === regex) && (!domain || entry.domain?.toLowerCase() === domain),
	);
}

export const blankDraft: RemoteDraft = { type: 'GitHub', matcherMode: 'domain' };

export function hasUnsavedEdits(
	draft: RemoteDraft | undefined,
	isNew: boolean,
	baseline: RemoteRuleDraft | undefined,
	origin?: RemoteDraft,
): boolean {
	if (draft == null) return false;
	if (isNew) return !areEqual(draft, origin ?? blankDraft);
	if (baseline == null) return false;

	const baselineDraft: RemoteDraft = { ...baseline, matcherMode: baseline.regex ? 'regex' : 'domain' };
	return !areEqual(projectEntry(draft), projectEntry(baselineDraft));
}

export type AppendState = { readonly origin?: object; readonly dirty: boolean };

export const idleAppend: AppendState = { dirty: false };

export function requestAppend(
	state: AppendState,
	origin: object,
): { action: 'start' | 'coalesce'; state: AppendState } {
	if (state.origin === origin) return { action: 'coalesce', state: { origin: origin, dirty: true } };

	return { action: 'start', state: { origin: origin, dirty: false } };
}

export function settleAppend(
	state: AppendState,
	origin: object,
	succeeded: boolean,
	current: object | undefined,
): { state: AppendState; promote: boolean; rewrite: boolean } {
	const next = state.origin === origin ? idleAppend : state;
	const promote = succeeded && current === origin;
	return { state: next, promote: promote, rewrite: promote && state.origin === origin && state.dirty };
}

const maxRecentWrites = 3;
export const recentWriteWindowMs = 5000;

export type RecordedWrite = { readonly entry: RemoteRuleDraft; readonly at: number };

function live(recent: readonly RecordedWrite[], now: number): RecordedWrite[] {
	return recent.filter(w => now - w.at <= recentWriteWindowMs);
}

export function rememberWrite(
	recent: readonly RecordedWrite[],
	written: RemoteRuleDraft,
	now: number,
): RecordedWrite[] {
	return [...live(recent, now), { entry: written, at: now }].slice(-maxRecentWrites);
}

export function consumeWrite(
	recent: readonly RecordedWrite[],
	current: RemoteRuleDraft | undefined,
	now: number,
): RecordedWrite[] | undefined {
	if (current == null) return undefined;

	const fresh = live(recent, now);
	const index = fresh.findIndex(w => areEqual(w.entry, current));
	return index === -1 ? undefined : fresh.slice(index + 1);
}
