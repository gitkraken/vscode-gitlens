import * as assert from 'assert';
import type { RemotesUrlsConfig } from '../../../../../config.js';
import type { RemoteRuleDraft } from '../../actions.js';
import type { RecordedWrite, RemoteDraft } from '../settings-remotes.utils.js';
import {
	consumeWrite,
	createRequestedDraft,
	findEntryIndex,
	findRequestedEntryIndex,
	hasUnsavedEdits,
	idleAppend,
	isEntryLive,
	isPersistable,
	projectEntry,
	recentWriteWindowMs,
	rememberWrite,
	requestAppend,
	settleAppend,
	urlsComplete,
} from '../settings-remotes.utils.js';

/**
 * The Custom Remotes editor (#5392 Doc C) mirrors the autolinks editor's
 * write-and-warn persistence model: `projectEntry`/`isPersistable` are the
 * correctness core — they guarantee the editor never writes an entry the
 * permissive `custom.ts` consumer would silently drop (no matcher, or an
 * incomplete `urls` block for `type: Custom`), and never writes a
 * schema-invalid explicit-`null` matcher (the inactive matcher is omitted
 * entirely, not nulled). These are pure functions, so they're covered
 * directly rather than through the rendered component.
 */
suite('settings — Custom Remotes editor entry projection', () => {
	suite('projectEntry', () => {
		test('a domain-mode draft yields a domain entry with no regex key', () => {
			const entry = projectEntry({ type: 'GitHub', matcherMode: 'domain', domain: 'git.example.com' });
			assert.strictEqual(entry.domain, 'git.example.com');
			assert.ok(!('regex' in entry), 'a domain-mode entry must not carry a regex key');
		});

		test('a regex-mode draft yields a regex entry with no domain key', () => {
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'regex',
				regex: String.raw`\bgit\.example\.com\b`,
			});
			assert.strictEqual(entry.regex, String.raw`\bgit\.example\.com\b`);
			assert.ok(!('domain' in entry), 'a regex-mode entry must not carry a domain key');
		});

		test('includes name when set', () => {
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'domain',
				domain: 'git.example.com',
				name: 'My Host',
			});
			assert.strictEqual(entry.name, 'My Host');
		});

		test('omits the default "https" protocol', () => {
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'domain',
				domain: 'git.example.com',
				protocol: 'https',
			});
			assert.ok(!('protocol' in entry), 'the default protocol must not be persisted');
		});

		test('includes a non-default protocol', () => {
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'domain',
				domain: 'git.example.com',
				protocol: 'ssh',
			});
			assert.strictEqual(entry.protocol, 'ssh');
		});

		test('includes ignoreSSLErrors when set', () => {
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'domain',
				domain: 'git.example.com',
				ignoreSSLErrors: true,
			});
			assert.strictEqual(entry.ignoreSSLErrors, true);
		});

		test('a type: Custom draft with urls keeps the urls block', () => {
			const urls = completeUrls();
			const entry = projectEntry({
				type: 'Custom',
				matcherMode: 'domain',
				domain: 'git.example.com',
				urls: urls,
			});
			assert.strictEqual(entry.urls, urls);
		});

		test('a non-Custom draft omits urls even when present', () => {
			const urls = completeUrls();
			const entry = projectEntry({
				type: 'GitHub',
				matcherMode: 'domain',
				domain: 'git.example.com',
				urls: urls,
			});
			assert.ok(!('urls' in entry), 'a non-Custom entry must never carry a urls block');
		});
	});

	suite('isPersistable', () => {
		test('no matcher (empty domain in domain-mode) is not persistable', () => {
			assert.strictEqual(isPersistable({ type: 'GitHub', matcherMode: 'domain', domain: '' }), false);
		});

		test('a domain present on a non-Custom draft is persistable', () => {
			assert.strictEqual(
				isPersistable({ type: 'GitHub', matcherMode: 'domain', domain: 'git.example.com' }),
				true,
			);
		});

		test('a regex present on a non-Custom draft is persistable', () => {
			assert.strictEqual(isPersistable({ type: 'GitHub', matcherMode: 'regex', regex: '.*' }), true);
		});

		test('a non-compiling regex is still persistable (write-and-warn)', () => {
			assert.strictEqual(isPersistable({ type: 'GitHub', matcherMode: 'regex', regex: '[' }), true);
		});

		test('a type: Custom draft with an incomplete urls block is not persistable', () => {
			const { fileRange: _fileRange, ...incomplete } = completeUrls();
			assert.strictEqual(
				isPersistable({
					type: 'Custom',
					matcherMode: 'domain',
					domain: 'git.example.com',
					urls: incomplete as unknown as RemotesUrlsConfig,
				}),
				false,
			);
		});

		test('a type: Custom draft with all 9 required urls fields is persistable', () => {
			assert.strictEqual(
				isPersistable({
					type: 'Custom',
					matcherMode: 'domain',
					domain: 'git.example.com',
					urls: completeUrls(),
				}),
				true,
			);
		});
	});

	// Sanity check on the fixture helper itself, so a future edit to
	// `requiredUrlFields` in the source can't silently desync from this test's assumptions.
	test('urlsComplete recognizes the fixture as complete', () => {
		assert.strictEqual(urlsComplete(completeUrls()), true);
	});
});

/**
 * `isEntryLive` reads a persisted config entry (no matcher-mode marker) and reports
 * whether it actually resolves in the consumer. It's what lets the editor tell the
 * truth when an in-progress edit is invalid: if the SAVED entry is still live, the
 * old matcher stays in effect, so the body says "unsaved" rather than "ignored".
 */
suite('settings — Custom Remotes editor live-entry predicate', () => {
	test('a saved entry with a matcher stays live even when the editing draft cleared it', () => {
		// The draft may be mid-clear/invalid, but the SAVED entry still resolves links
		assert.strictEqual(isEntryLive({ type: 'GitHub', domain: 'git.corp.com' }), true);
	});

	test('a regex-matcher entry is live', () => {
		assert.strictEqual(isEntryLive({ type: 'GitHub', regex: String.raw`\bgit\.corp\.com\b` }), true);
	});

	test('an entry with no matcher is not live', () => {
		assert.strictEqual(isEntryLive({ type: 'GitHub' }), false);
	});

	test('a type: Custom entry with a complete urls block is live', () => {
		assert.strictEqual(isEntryLive({ type: 'Custom', domain: 'git.corp.com', urls: completeUrls() }), true);
	});

	test('a type: Custom entry with an incomplete urls block is not live', () => {
		const { fileRange: _fileRange, ...incomplete } = completeUrls();
		assert.strictEqual(
			isEntryLive({ type: 'Custom', domain: 'git.corp.com', urls: incomplete as unknown as RemotesUrlsConfig }),
			false,
		);
	});

	test('a type: Custom entry with no urls block is not live', () => {
		assert.strictEqual(isEntryLive({ type: 'Custom', domain: 'git.corp.com' }), false);
	});

	test('an undefined entry (brand-new row) is not live', () => {
		assert.strictEqual(isEntryLive(undefined), false);
	});
});

/**
 * `findEntryIndex` relocates an open draft after an external `settings.json` edit
 * shifts the `remotes` array, so a later commit rewrites the entry we were editing
 * instead of whatever slid into its old index. Deep-equality is key-order-insensitive
 * so a hand-edit that merely reorders keys doesn't read as a different entry.
 */
suite('settings — Custom Remotes editor baseline relocation', () => {
	test('finds the baseline at a shifted index', () => {
		const baseline: RemoteRuleDraft = { type: 'GitHub', domain: 'git.corp.com' };
		const entries: RemoteRuleDraft[] = [
			{ type: 'GitLab', domain: 'gitlab.corp.com' },
			{ type: 'GitHub', domain: 'git.corp.com' },
		];
		assert.strictEqual(findEntryIndex(entries, baseline), 1);
	});

	test('matches regardless of key order (external hand-edit reordered keys)', () => {
		const baseline: RemoteRuleDraft = { type: 'GitHub', domain: 'git.corp.com', name: 'Corp' };
		const entries: RemoteRuleDraft[] = [{ name: 'Corp', domain: 'git.corp.com', type: 'GitHub' }];
		assert.strictEqual(findEntryIndex(entries, baseline), 0);
	});

	test('returns -1 when the baseline entry is gone (removed/changed externally)', () => {
		const baseline: RemoteRuleDraft = { type: 'GitHub', domain: 'git.corp.com' };
		const entries: RemoteRuleDraft[] = [{ type: 'GitLab', domain: 'gitlab.corp.com' }];
		assert.strictEqual(findEntryIndex(entries, baseline), -1);
	});

	test('returns -1 for an undefined baseline (nothing to relocate)', () => {
		const entries: RemoteRuleDraft[] = [{ type: 'GitHub', domain: 'git.corp.com' }];
		assert.strictEqual(findEntryIndex(entries, undefined), -1);
	});
});

suite('settings — Custom Remotes editor host requests', () => {
	suite('createRequestedDraft', () => {
		test('a domain request opens a domain-mode draft with the type, domain, and name', () => {
			const draft = createRequestedDraft({ kind: 'draft', type: 'Custom', domain: 'git.acme.io', name: 'Acme' });
			assert.deepStrictEqual(draft, {
				type: 'Custom',
				matcherMode: 'domain',
				domain: 'git.acme.io',
				name: 'Acme',
			});
		});

		test('a regex request opens a regex-mode draft without a domain', () => {
			const regex = String.raw`^(?:https?://)?(?:[^@/]+@)?(git\.acme\.io/code)/scm/(.+?)(?:\.git)?/?$`;
			const draft = createRequestedDraft({
				kind: 'draft',
				type: 'BitbucketServer',
				domain: 'git.acme.io',
				regex: regex,
			});
			assert.deepStrictEqual(draft, { type: 'BitbucketServer', matcherMode: 'regex', regex: regex });
		});

		test('a request with no matcher opens an empty domain-mode draft', () => {
			assert.deepStrictEqual(createRequestedDraft({ kind: 'draft', type: 'GitLab' }), {
				type: 'GitLab',
				matcherMode: 'domain',
			});
		});

		test('a Custom draft without URL templates stays unsaved', () => {
			assert.strictEqual(
				isPersistable(createRequestedDraft({ kind: 'draft', type: 'Custom', domain: 'git.acme.io' })),
				false,
			);
		});
	});

	suite('findRequestedEntryIndex', () => {
		const entries: RemoteRuleDraft[] = [
			{ type: 'GitLab', domain: 'gitlab.acme.io' },
			{ type: 'Custom', domain: 'Git.Acme.io' },
			{ type: 'GitHub', regex: String.raw`\bgit\.acme\.io\b` },
			{ type: 'GitHub', domain: 'git.acme.io' },
		];

		test('matches the first entry with the domain, ignoring case', () => {
			assert.strictEqual(findRequestedEntryIndex(entries, { kind: 'reveal', domain: 'git.acme.io' }), 1);
		});

		test('matches a regex entry exactly', () => {
			assert.strictEqual(
				findRequestedEntryIndex(entries, { kind: 'reveal', regex: String.raw`\bgit\.acme\.io\b` }),
				2,
			);
		});

		test('returns -1 when no entry matches', () => {
			assert.strictEqual(findRequestedEntryIndex(entries, { kind: 'reveal', domain: 'git.other.io' }), -1);
		});

		test('returns -1 for a request without a domain or regex', () => {
			assert.strictEqual(findRequestedEntryIndex(entries, { kind: 'reveal' }), -1);
		});
	});
});

suite('settings — Custom Remotes editor unsaved-edit predicate', () => {
	const baseline: RemoteRuleDraft = { type: 'GitHub', domain: 'git.acme.io' };

	test('no draft has no unsaved edits', () => {
		assert.strictEqual(hasUnsavedEdits(undefined, false, undefined), false);
	});

	test('a new blank draft is not unsaved', () => {
		assert.strictEqual(hasUnsavedEdits({ type: 'GitHub', matcherMode: 'domain' }, true, undefined), false);
	});

	test('a new draft is compared with the draft it started from', () => {
		const requested: RemoteDraft = { type: 'Custom', matcherMode: 'domain', domain: 'bb.acme.io' };
		assert.strictEqual(hasUnsavedEdits({ ...requested }, true, undefined, requested), false);
		assert.strictEqual(hasUnsavedEdits({ ...requested, name: 'Acme' }, true, undefined, requested), true);
	});

	test('a new draft that left the blank default is unsaved', () => {
		assert.strictEqual(hasUnsavedEdits({ type: 'GitLab', matcherMode: 'domain' }, true, undefined), true);
		assert.strictEqual(
			hasUnsavedEdits({ type: 'GitHub', matcherMode: 'domain', domain: 'git.acme.io' }, true, undefined),
			true,
		);
	});

	test('a persisted draft equal to its baseline is not unsaved', () => {
		assert.strictEqual(hasUnsavedEdits({ ...baseline, matcherMode: 'domain' }, false, baseline), false);
	});

	test('a persisted draft that differs from its baseline is unsaved', () => {
		assert.strictEqual(
			hasUnsavedEdits({ ...baseline, matcherMode: 'domain', name: 'Acme' }, false, baseline),
			true,
		);
		assert.strictEqual(hasUnsavedEdits({ type: 'GitHub', matcherMode: 'domain' }, false, baseline), true);
	});

	test('an explicit default protocol is not an edit', () => {
		assert.strictEqual(
			hasUnsavedEdits({ ...baseline, matcherMode: 'domain', protocol: 'https' }, false, baseline),
			false,
		);
	});
});

suite('settings — Custom Remotes editor append coalescing', () => {
	const origin = {};

	test('the first append starts; a second while in flight coalesces and marks dirty', () => {
		const first = requestAppend(idleAppend, origin);
		assert.strictEqual(first.action, 'start');

		const second = requestAppend(first.state, origin);
		assert.strictEqual(second.action, 'coalesce');
		assert.strictEqual(second.state.dirty, true);
	});

	test('a clean success promotes without a rewrite and goes idle', () => {
		const { state } = requestAppend(idleAppend, origin);
		const settled = settleAppend(state, origin, true, origin);
		assert.deepStrictEqual([settled.promote, settled.rewrite, settled.state], [true, false, idleAppend]);
	});

	test('a dirty success promotes and rewrites once', () => {
		const dirty = requestAppend(requestAppend(idleAppend, origin).state, origin).state;
		const settled = settleAppend(dirty, origin, true, origin);
		assert.deepStrictEqual([settled.promote, settled.rewrite], [true, true]);
	});

	test('a failure does not promote and lets the next commit retry', () => {
		const { state } = requestAppend(idleAppend, origin);
		const settled = settleAppend(state, origin, false, origin);
		assert.strictEqual(settled.promote, false);
		assert.strictEqual(requestAppend(settled.state, origin).action, 'start');
	});

	test('a replaced draft is never promoted by the old write', () => {
		const { state } = requestAppend(idleAppend, origin);
		const settled = settleAppend(state, origin, true, {});
		assert.deepStrictEqual([settled.promote, settled.rewrite], [false, false]);
	});
});

suite('settings — Custom Remotes editor own-write echoes', () => {
	const first: RemoteRuleDraft = { type: 'GitHub', domain: 'a.io' };
	const latest: RemoteRuleDraft = { type: 'GitHub', domain: 'b.io' };
	const entries = (recent: RecordedWrite[] | undefined) => recent?.map(w => w.entry);

	test('a delayed echo of the append, after coalesced edits that were never recorded, is still ours', () => {
		const recent = rememberWrite([], first, 0);
		assert.deepStrictEqual(consumeWrite(recent, first, 100), []);
	});

	test('acknowledging a write retires it and every older one', () => {
		const recent = rememberWrite(rememberWrite([], first, 0), latest, 10);
		assert.deepStrictEqual(entries(consumeWrite(recent, first, 20)), [latest]);
		assert.deepStrictEqual(entries(consumeWrite(recent, latest, 20)), []);
	});

	test('an outside revert to an already-acknowledged value is external', () => {
		const recent = rememberWrite(rememberWrite([], first, 0), latest, 10);
		const afterFirst = consumeWrite(recent, first, 20);
		assert.ok(afterFirst != null);
		assert.strictEqual(consumeWrite(afterFirst, first, 30), undefined);
	});

	test('a value written within the window is still ours', () => {
		const recent = rememberWrite([], first, 0);
		assert.notStrictEqual(consumeWrite(recent, first, recentWriteWindowMs), undefined);
	});

	test('a value written past the window is external', () => {
		const recent = rememberWrite([], first, 0);
		assert.strictEqual(consumeWrite(recent, first, recentWriteWindowMs + 1), undefined);
	});

	test('a value we never wrote is an outside edit', () => {
		const recent = rememberWrite(rememberWrite([], first, 0), latest, 0);
		assert.strictEqual(consumeWrite(recent, { type: 'GitHub', domain: 'c.io' }, 1), undefined);
		assert.strictEqual(consumeWrite(recent, undefined, 1), undefined);
	});

	test('only the last three writes are remembered', () => {
		let recent: RecordedWrite[] = [];
		for (const d of ['1', '2', '3', '4']) {
			recent = rememberWrite(recent, { type: 'GitHub', domain: d }, 0);
		}
		assert.strictEqual(recent.length, 3);
		assert.strictEqual(consumeWrite(recent, { type: 'GitHub', domain: '1' }, 1), undefined);
	});
});

/** A `urls` block with all 9 schema-required fields populated. */
function completeUrls(): RemotesUrlsConfig {
	return {
		repository: 'https://example.com/repository',
		branches: 'https://example.com/branches',
		branch: 'https://example.com/branch',
		commit: 'https://example.com/commit',
		file: 'https://example.com/file',
		fileInBranch: 'https://example.com/fileInBranch',
		fileInCommit: 'https://example.com/fileInCommit',
		fileLine: 'https://example.com/fileLine',
		fileRange: 'https://example.com/fileRange',
	};
}
