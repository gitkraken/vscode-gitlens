import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationService } from '../integrationService.js';
import type { PullRequestReviewWriteOptions } from '../manager.js';
import { createFakeRuntime } from './fakeRuntime.js';

const target = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'Viewer',
	owner: 'org',
	repo: 'repo',
	number: 5,
	expectedNodeId: 'PR_5',
};
const head = 'b'.repeat(40);
const base = 'a'.repeat(40);
const inline = { path: 'src/file.ts', line: 4, side: 'RIGHT', body: 'Change this' } as const;
const fileComment = { subjectType: 'FILE' as const, path: inline.path, body: 'Review the whole file' };
const submit = { ...target, action: 'submit', expectedHeadSha: head, event: 'comment', body: 'Feedback' } as const;
const reply = { ...target, action: 'reply', threadId: 'Thread', body: 'Answer' } as const;
const dismiss = { ...target, action: 'dismiss', reviewId: 'Review', message: 'Fixed' } as const;
const identity = { id: 'Repo', owner: { login: 'Org' }, name: 'Repo' };
const pr = {
	__typename: 'PullRequest',
	repository: identity,
	id: 'PR_5',
	number: 5,
	url: 'https://github.com/Org/Repo/pull/5',
	title: 'Title',
	body: 'Description',
	state: 'OPEN',
	baseRefName: 'main',
	baseRefOid: base,
	headRefOid: head,
	isDraft: false,
	viewerDidAuthor: false,
	pending: { nodes: [] },
};
const review = {
	id: 'Review',
	state: 'APPROVED',
	author: { login: 'Viewer' },
	url: pr.url,
	body: 'Feedback',
	submittedAt: '2026-01-01T00:00:00Z',
	commit: { oid: head },
};
const root = {
	id: 'Comment',
	fullDatabaseId: '4904610438',
	replyTo: null,
	state: 'SUBMITTED',
	publishedAt: review.submittedAt,
	body: 'Root',
	url: pr.url,
	author: review.author,
	pullRequestReview: { id: review.id },
};
const page = (nodes: (object | null)[], next?: string) => ({
	nodes: nodes,
	pageInfo: { hasNextPage: next != null, endCursor: next ?? null },
});
const thread = {
	id: 'Thread',
	path: inline.path,
	line: 4,
	originalLine: 4,
	startLine: null,
	startDiffSide: null,
	originalStartLine: null,
	diffSide: 'RIGHT',
	isResolved: false,
	isOutdated: false,
	viewerCanReply: true,
	viewerCanResolve: true,
	viewerCanUnresolve: false,
	comments: page([root]),
};
const patch = '@@ -1,3 +1,4 @@\n context\n-old\n+new\n+added\n context\n@@ -12 +13 @@\n-old2\n+new2';
const comparison = { base_commit: { sha: base }, files: [{ filename: inline.path, patch: patch }] };
const submitted = (count = 0, state = 'COMMENTED', sha = head) => ({
	data: {
		addPullRequestReview: {
			pullRequestReview: {
				...review,
				state: state,
				pullRequest: { id: pr.id, headRefOid: sha },
				comments: { totalCount: count },
			},
		},
	},
});
type Request = {
	query: string;
	variables: Record<string, unknown>;
	path: string;
	origin: string;
	auth: string | null;
	mutation: boolean;
	redirect?: RequestInit['redirect'];
};
function targetData(changes: object = {}, entity?: object, permission: string | null = 'WRITE') {
	const current = { ...pr, ...changes };
	return {
		data: {
			repository: {
				...identity,
				fullDatabaseId: '10',
				viewerPermission: permission,
				isArchived: false,
				isDisabled: false,
				isLocked: false,
			},
			node: {
				...pr,
				baseRef: { target: { oid: current.baseRefOid } },
				headRef: { target: { oid: current.headRefOid } },
				...changes,
			},
			entity: entity,
		},
	};
}
function entity(row: typeof thread | typeof review, prId = pr.id) {
	return {
		...row,
		__typename: 'state' in row ? 'PullRequestReview' : 'PullRequestReviewThread',
		pullRequest: { id: prId },
	};
}
function items(id: string, nodes: (object | null)[], next?: string) {
	return { data: { node: { id: id, items: page(nodes, next) } } };
}
async function fixture(
	run: (
		manager: ReturnType<typeof createIntegrationService>,
		calls: Request[],
		replace: () => Promise<boolean>,
		store: (token: string, origin: string, connectionId: string) => Promise<boolean>,
	) => Promise<void>,
	override?: (call: Request) => object | undefined | Promise<object | undefined>,
	domain?: string,
) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = (token: string, origin?: string, connectionId = target.connectionId) =>
		configured.storeSession(origin ? GitSelfManagedHostIntegrationId.CloudGitHubEnterprise : target.providerId, {
			id: connectionId,
			accessToken: token,
			account: { id: 'viewer', label: 'Viewer' },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: origin ?? 'github.com',
		});
	if (domain) {
		await store('token-cloud');
	}
	await store('token-selected', domain);
	const calls: Request[] = [];
	const handle = async (url: string | URL, init: RequestInit = {}, mutation = false) => {
		const parsed =
			typeof init.body === 'string'
				? (JSON.parse(init.body) as { query?: string; variables?: Record<string, unknown> })
				: {};
		const query = parsed.query ?? '';
		const call: Request = {
			query: query,
			variables: parsed.variables ?? parsed,
			path: new URL(url).pathname,
			origin: new URL(url).origin,
			auth: new Headers(init.headers).get('authorization'),
			mutation: mutation,
			redirect: init.redirect,
		};
		calls.push(call);
		const result = await override?.(call);
		if (result) return result instanceof Response ? result : Response.json(result);
		if (query.startsWith('query WriteViewer')) return Response.json({ data: { viewer: { login: 'viewer' } } });
		if (query.startsWith('query ReviewTarget')) {
			return Response.json(
				targetData({}, call.variables.entityId === 'Review' ? entity(review) : entity(thread)),
			);
		}
		if (query.startsWith('query ReviewPage')) {
			return Response.json(items(pr.id, query.includes('items: reviews(') ? [review] : [thread]));
		}
		if (call.path.includes('/compare/')) return Response.json(comparison);
		if (query.startsWith('mutation SubmitReview')) return Response.json(submitted());

		throw new Error('Unplanned call');
	};
	runtime.http.fetch = (url, init) => handle(url, init);
	runtime.http.fetchMutation = (url, init) => handle(url, init, true);
	const manager = createIntegrationService(runtime);
	try {
		await run(manager, calls, () => store('changed', domain), store);
		for (const call of calls) {
			if (domain) {
				assert.equal(call.origin, domain);
				assert.equal(call.redirect, 'error');
				assert.match(call.path, /^\/api\/(graphql$|v3\/repositories\/10(?:\/|$))/);
			}
			assert.match(call.auth ?? '', /token-selected$/);
			if (call.mutation) {
				assert.equal(call.redirect, 'error');
			}
			if (call.query.startsWith('mutation') || call.path.endsWith('/replies')) {
				assert.equal(call.mutation, true);
			}
		}
	} finally {
		manager.dispose();
		configured.dispose();
	}
}
const mutations = (calls: Request[]) => calls.filter(call => call.mutation);
const draftComment = {
	...root,
	id: 'DraftComment',
	viewerCanUpdate: true,
	viewerCanDelete: true,
	state: 'PENDING',
	viewerDidAuthor: true,
	pullRequestReview: { id: 'Pending' },
};
const draftNode = {
	id: 'Pending',
	viewerCanUpdate: true,
	state: 'PENDING',
	viewerDidAuthor: true,
	body: 'Summary',
	commit: { oid: head },
	comments: { ...page([draftComment]), totalCount: 1 },
};
const pending = { nodes: [draftNode] };
const draftThread = { ...thread, startLine: 4, originalStartLine: 4, comments: page([draftComment]) };
const draft = {
	id: draftNode.id,
	body: draftNode.body,
	commitSha: head,
	comments: [
		{
			id: draftComment.id,
			threadId: draftThread.id,
			replyToId: null,
			body: draftComment.body,
			path: thread.path,
			line: 4,
			side: 'RIGHT' as const,
			startLine: null,
			startSide: null,
			originalLine: 4,
			originalStartLine: null,
			isOutdated: false,
		},
	],
};
const finish = {
	...target,
	action: 'submit-pending' as const,
	expectedHeadSha: head,
	expectedPendingReview: draft,
	event: 'comment' as const,
};
const discard = { ...target, action: 'discard-pending' as const, expectedHeadSha: head, expectedPendingReview: draft };
const deleted = { data: { deletePullRequestReview: { pullRequestReview: { id: draft.id, state: 'PENDING' } } } };
function pendingResponse(call: Request) {
	if (call.query.includes('ReviewTarget')) return targetData({ pending: pending });
	if (call.query.includes('items: reviewThreads(')) return items(pr.id, [draftThread]);
	return undefined;
}

const startDraft = { ...target, action: 'start-pending', expectedHeadSha: head } as const;
const updateDraft = { ...discard, action: 'update-pending', body: 'New summary' } as const;
const addDraft = { ...discard, action: 'add-pending-comment', comment: inline } as const;
const replyDraft = {
	...discard,
	action: 'reply-pending',
	threadId: 'Published',
	body: 'Private reply',
	expectedAnchor: draft.comments[0],
} as const;
const editDraft = { ...discard, action: 'edit-pending-comment', commentId: draftComment.id, body: 'Edited' } as const;
const deleteDraft = { ...discard, action: 'delete-pending-comment', commentId: draftComment.id } as const;
const publishedThread = { ...thread, id: replyDraft.threadId };
const savedReview = { ...draftNode, pullRequest: { id: pr.id } };
const savedComment = { ...draftComment, pullRequestReview: { id: draft.id, state: 'PENDING' } };

function draftRead(call: Request, comments: object[], threads: object[], body = draft.body) {
	if (call.query.includes('ReviewTarget')) {
		return targetData(
			{
				pending: {
					nodes: [{ ...draftNode, body: body, comments: { ...page(comments), totalCount: comments.length } }],
				},
			},
			entity(publishedThread),
		);
	}
	if (call.query.includes('items: reviewThreads(')) return items(pr.id, threads);
	return undefined;
}

suite('IntegrationManager GitHub pull request diff sessions', () => {
	const diff = { ...target, baseSha: base, headSha: head };
	function diffResponse(call: Request) {
		if (call.query.includes('ReviewTarget')) return targetData({ changedFiles: 1 });
		if (call.path.includes('/compare/')) {
			return {
				...comparison,
				files: [{ filename: inline.path, status: 'modified', patch: patch, additions: 3, deletions: 2 }],
			};
		}
		return undefined;
	}

	test('verifies the selected login before reading the canonical GitHub.com diff', async () => {
		await fixture(async (manager, calls) => {
			const input = { ...diff, domain: 'https://github.com' };
			const reading = manager.getPullRequestDiff(input);
			input.headSha = base;
			input.connectionId = 'other';
			const result = await reading;
			assert.ok(result.ok && result.complete);
			assert.equal(result.files[0].path, inline.path);
			assert.match(calls[0].query, /WriteViewer/);
			assert.ok(calls.every(call => call.origin === 'https://api.github.com'));
			assert.ok(calls.some(call => call.path === `/repositories/10/compare/${base}...${head}`));
			assert.equal(mutations(calls).length, 0);
		}, diffResponse);
	});

	test('rejects other providers, hosts, connections and accounts before reading the PR', async () => {
		await fixture(async (manager, calls) => {
			for (const [input, reason] of [
				[
					{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, domain: 'https://ghe.test' },
					'unsupported',
				],
				[{ providerId: GitCloudHostIntegrationId.GitLab }, 'unsupported'],
				[{ domain: 'https://elsewhere.test' }, 'invalid-input'],
				[{ connectionId: 'missing' }, 'no-connection'],
				[{ expectedLogin: '' }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await manager.getPullRequestDiff({ ...diff, ...input }), {
					ok: false,
					reason: reason,
				});
			}
			assert.equal(calls.length, 0);
			assert.deepEqual(await manager.getPullRequestDiff({ ...diff, expectedLogin: 'other' }), {
				ok: false,
				reason: 'account-mismatch',
			});
			assert.equal(calls.length, 1);
			assert.match(calls[0].query, /WriteViewer/);
		});
	});

	test('discards the diff when the selected credential changes during comparison', async () => {
		let replaceSession: () => Promise<boolean>;
		await fixture(
			async (manager, calls, replace) => {
				replaceSession = replace;
				assert.deepEqual(await manager.getPullRequestDiff(diff), { ok: false, reason: 'no-connection' });
				assert.ok(calls.some(call => call.path.includes('/compare/')));
				assert.equal(mutations(calls).length, 0);
			},
			async call => {
				if (call.path.includes('/compare/')) {
					await replaceSession();
				}
				return diffResponse(call);
			},
		);
	});

	test('rejects a mismatched canonical PR before requesting the comparison', async () => {
		await fixture(async (manager, calls) => {
			for (const input of [{ expectedNodeId: 'PR_6' }, { number: 6 }, { owner: 'elsewhere' }]) {
				assert.deepEqual(await manager.getPullRequestDiff({ ...diff, ...input }), {
					ok: false,
					reason: 'not-found',
				});
			}
			assert.ok(!calls.some(call => call.path.includes('/compare/')));
			assert.equal(mutations(calls).length, 0);
		}, diffResponse);
	});
});

suite('IntegrationManager GitHub reviews in a SHA-256 repository', () => {
	const sha256Head = 'b'.repeat(64);
	const sha256Base = 'a'.repeat(64);
	const heads = { headRefOid: sha256Head, baseRefOid: sha256Base };

	test('reads the diff', async () => {
		await fixture(
			async (manager, calls) => {
				const result = await manager.getPullRequestDiff({
					...target,
					baseSha: sha256Base,
					headSha: sha256Head,
				});
				assert.ok(result.ok && result.complete);
				assert.ok(calls.some(call => call.path === `/repositories/10/compare/${sha256Base}...${sha256Head}`));
			},
			call => {
				if (call.query.includes('ReviewTarget')) return targetData({ ...heads, changedFiles: 1 });
				if (!call.path.includes('/compare/')) return undefined;
				return {
					base_commit: { sha: sha256Base },
					files: [{ filename: inline.path, status: 'modified', patch: patch, additions: 3, deletions: 2 }],
				};
			},
		);
	});

	test('dispatches a draft, a pending decision and a submitted review at the approved head', async () => {
		const sha256Draft = { ...draft, commitSha: sha256Head };
		for (const input of [
			{ ...startDraft, expectedHeadSha: sha256Head },
			{ ...submit, expectedHeadSha: sha256Head },
			{ ...finish, expectedHeadSha: sha256Head, expectedPendingReview: sha256Draft },
		]) {
			await fixture(
				async (manager, calls) => {
					await manager.writePullRequestReview(input);
					assert.equal(mutations(calls).length, 1, input.action);
				},
				call => {
					if (call.query.includes('ReviewTarget')) {
						return targetData({
							...heads,
							pending: {
								nodes:
									input.action === 'submit-pending'
										? [{ ...draftNode, commit: { oid: sha256Head } }]
										: [],
							},
						});
					}
					if (call.query.includes('items: reviewThreads(')) return items(pr.id, [draftThread]);
					return undefined;
				},
			);
		}
	});
});

suite('IntegrationManager GitHub draft saves', () => {
	test('starts at the approved head without sending an event or forwarding extra fields', async () => {
		for (const body of [undefined, 'Summary']) {
			let sent = false;
			await fixture(
				async (manager, calls) => {
					const input = { ...startDraft, body: body, event: 'approve', threads: [inline] };
					const result = await manager.writePullRequestReview(input);
					assert.ok(result.ok && result.status === 'saved');
					assert.equal(result.reviewId, draft.id);
					assert.deepEqual(result.snapshot?.pendingReview, { ...draft, body: body ?? '', comments: [] });
					const [call] = mutations(calls);
					assert.equal(mutations(calls).length, 1);
					assert.match(call.query, /addPullRequestReview\(/);
					assert.doesNotMatch(call.query, /event/);
					assert.deepEqual(call.variables.input, {
						pullRequestId: pr.id,
						commitOID: head,
						...(body && { body: body }),
					});
				},
				call => {
					if (call.mutation) {
						sent = true;
						return { data: { change: { pullRequestReview: { ...savedReview, body: body ?? '' } } } };
					}

					return sent ? draftRead(call, [], [], body ?? '') : undefined;
				},
			);
		}
	});

	test('saves one change, retaining the review, unrelated drafts and published conversation', async () => {
		const edited = { ...savedComment, body: editDraft.body };
		const added = { ...savedComment, id: 'New', body: inline.body };
		const response = { ...savedComment, id: 'Reply', body: replyDraft.body, replyTo: { id: root.id } };
		const newThread = { ...thread, id: 'Another', comments: page([added]) };
		const cases = [
			{
				input: updateDraft,
				mutation: 'updatePullRequestReview',
				variables: { pullRequestReviewId: draft.id, body: updateDraft.body },
				data: { change: { pullRequestReview: { ...savedReview, body: updateDraft.body } } },
				comments: [draftComment],
				threads: [draftThread, publishedThread],
				expected: { ...draft, body: updateDraft.body },
				commentId: undefined,
			},
			{
				input: addDraft,
				mutation: 'addPullRequestReviewThread',
				variables: { pullRequestReviewId: draft.id, ...inline },
				data: { addPullRequestReviewThread: { thread: newThread } },
				comments: [draftComment, added],
				threads: [draftThread, newThread, publishedThread],
				expected: {
					...draft,
					comments: [
						...draft.comments,
						{ ...draft.comments[0], id: added.id, body: added.body, threadId: newThread.id },
					],
				},
				commentId: added.id,
			},
			{
				input: replyDraft,
				mutation: 'addPullRequestReviewThreadReply',
				variables: {
					pullRequestReviewId: draft.id,
					pullRequestReviewThreadId: publishedThread.id,
					body: replyDraft.body,
				},
				data: { addPullRequestReviewThreadReply: { comment: response } },
				comments: [draftComment, response],
				threads: [draftThread, { ...publishedThread, comments: page([root, response]) }],
				expected: {
					...draft,
					comments: [
						...draft.comments,
						{
							...draft.comments[0],
							id: response.id,
							body: response.body,
							threadId: publishedThread.id,
							replyToId: root.id,
						},
					],
				},
				commentId: response.id,
			},
			{
				input: editDraft,
				mutation: 'updatePullRequestReviewComment',
				variables: { pullRequestReviewCommentId: draftComment.id, body: editDraft.body },
				data: { updatePullRequestReviewComment: { pullRequestReviewComment: edited } },
				comments: [edited],
				threads: [{ ...draftThread, comments: page([edited]) }, publishedThread],
				expected: { ...draft, comments: [{ ...draft.comments[0], body: editDraft.body }] },
				commentId: edited.id,
			},
			{
				input: deleteDraft,
				mutation: 'deletePullRequestReviewComment',
				variables: { id: draftComment.id },
				data: {
					deletePullRequestReviewComment: {
						pullRequestReview: draftNode,
						pullRequestReviewComment: draftComment,
					},
				},
				comments: [],
				threads: [publishedThread],
				expected: { ...draft, comments: [] },
				commentId: draftComment.id,
			},
		];
		for (const scenario of cases) {
			let sent = false;
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview(scenario.input);
					assert.ok(result.ok && result.status === 'saved', JSON.stringify(result));
					assert.equal(result.reviewId, draft.id);
					assert.equal(result.commentId, scenario.commentId);
					assert.deepEqual(result.snapshot?.pendingReview, scenario.expected);
					assert.deepEqual(
						result.snapshot.threads.map(row => row.comments.map(comment => comment.id)),
						[[root.id]],
					);
					assert.equal(result.snapshot.threads[0].viewerCanReplyPending, true);
					assert.equal(result.snapshot.threads[0].viewerCanReply, false);
					assert.equal(mutations(calls).length, 1);
					const [call] = mutations(calls);
					assert.ok(call.query.includes(`${scenario.mutation}(`));
					assert.deepEqual(call.variables.input, scenario.variables);
					assert.equal(call.path, '/graphql');
				},
				call => {
					if (call.mutation) {
						sent = true;
						return { data: scenario.data };
					}

					return sent
						? draftRead(call, scenario.comments, scenario.threads, scenario.expected.body)
						: draftRead(call, [draftComment], [draftThread, publishedThread]);
				},
			);
		}
	});

	test('refuses unsafe empty summaries and removal of the last draft without a summary', async () => {
		for (const [input, body] of [
			[deleteDraft, ''],
			[updateDraft, ''],
			[{ ...updateDraft, body: '' }, draft.body],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(
						await manager.writePullRequestReview({
							...input,
							expectedPendingReview: { ...draft, body: body },
						}),
						{ ok: false, reason: 'unsupported' },
					);
					assert.equal(mutations(calls).length, 0);
				},
				call => draftRead(call, [draftComment], [draftThread], body),
			);
		}
	});

	test('binds account, canonical target, review, comment identity and approved anchor before dispatch', async () => {
		await fixture(async (manager, calls) => {
			for (const [input, reason] of [
				[startDraft, 'pending-review'],
				[{ ...startDraft, expectedHeadSha: base }, 'head-changed'],
				[{ ...updateDraft, expectedLogin: 'other' }, 'account-mismatch'],
				[{ ...updateDraft, connectionId: 'different' }, 'no-connection'],
				[{ ...editDraft, expectedNodeId: 'other' }, 'not-found'],
				[
					{
						...addDraft,
						providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
						domain: 'https://test.example',
					},
					'unsupported',
				],
				[{ ...deleteDraft, commentId: root.id }, 'pending-review-changed'],
				[
					{
						...editDraft,
						expectedPendingReview: {
							...draft,
							comments: [{ ...draft.comments[0], threadId: 'elsewhere' }],
						},
					},
					'pending-review-changed',
				],
				[
					{
						...editDraft,
						expectedPendingReview: {
							...draft,
							comments: [{ ...draft.comments[0], replyToId: root.id }],
						},
					},
					'pending-review-changed',
				],
			] satisfies [PullRequestReviewWriteOptions, string][]) {
				assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
			}

			assert.equal(mutations(calls).length, 0);
		}, pendingResponse);
	});

	test('copies the proposed comment before asynchronous connection selection', async () => {
		await fixture(
			async (manager, calls) => {
				const comment = { ...inline };
				const adding = manager.writePullRequestReview({ ...addDraft, comment: comment });
				Object.assign(comment, { line: 99 });
				assert.deepEqual(await adding, { ok: false, reason: 'outcome-unknown' });
				assert.deepEqual(mutations(calls)[0].variables.input, { pullRequestReviewId: draft.id, ...inline });
			},
			call => (call.mutation ? { data: {} } : pendingResponse(call)),
		);
	});

	test('checks new anchors and rejects moved or outdated threads and changed permissions', async () => {
		for (const [input, changes, reason] of [
			[{ ...addDraft, comment: { ...inline, line: 99 } }, {}, 'invalid-anchor'],
			[replyDraft, { isOutdated: true, line: null }, 'invalid-anchor'],
			[replyDraft, { line: 3 }, 'invalid-anchor'],
			[replyDraft, { viewerCanReply: false }, 'forbidden'],
			[replyDraft, { pullRequest: { id: 'other' } }, 'not-found'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), {
						ok: false,
						reason: reason,
						...(reason === 'invalid-anchor' && { commentIndex: 0 }),
					});
					assert.equal(mutations(calls).length, 0);
				},
				call =>
					call.query.includes('ReviewTarget')
						? targetData({ pending: pending }, { ...entity(publishedThread), ...changes })
						: pendingResponse(call),
			);
		}
	});

	test('rechecks the full review and permissions after reading the threads', async () => {
		for (const [input, changes, reason] of [
			[updateDraft, { viewerCanUpdate: false }, 'forbidden'],
			[editDraft, { viewerCanUpdate: false }, 'forbidden'],
			[deleteDraft, { viewerCanDelete: false }, 'forbidden'],
			[editDraft, { viewerDidAuthor: false }, 'pending-review-changed'],
			[updateDraft, { id: 'replacement' }, 'pending-review-changed'],
			[updateDraft, { state: 'COMMENTED' }, 'pending-review-changed'],
			[addDraft, { body: 'Concurrent edit' }, 'pending-review-changed'],
			[deleteDraft, { body: 'Concurrent edit' }, 'pending-review-changed'],
		] as const) {
			let reads = 0;
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
				call => {
					if (call.query.includes('ReviewTarget') && ++reads === 2) {
						if (input === updateDraft) {
							return targetData({ pending: { nodes: [{ ...draftNode, ...changes }] } });
						}
						return draftRead(call, [{ ...draftComment, ...changes }], [draftThread]);
					}
					return pendingResponse(call);
				},
			);
		}
	});

	test('never retries a lost reply or accepts a published comment as a draft', async () => {
		for (const lost of [true, false]) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(replyDraft), {
						ok: false,
						reason: 'outcome-unknown',
					});
					assert.equal(mutations(calls).length, 1);
				},
				call => {
					if (!call.mutation) return draftRead(call, [draftComment], [draftThread, publishedThread]);
					if (lost) throw new Error('lost');
					return {
						data: {
							addPullRequestReviewThreadReply: {
								comment: {
									...savedComment,
									body: replyDraft.body,
									replyTo: { id: root.id },
									state: 'SUBMITTED',
								},
							},
						},
					};
				},
			);
		}
	});

	test('stops before dispatch if the selected session changes during draft validation', async () => {
		let change: () => Promise<boolean>;
		await fixture(
			async (manager, calls, replace) => {
				change = replace;
				assert.deepEqual(await manager.writePullRequestReview(editDraft), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(mutations(calls).length, 0);
			},
			async call => {
				if (call.query.includes('items: reviewThreads(')) {
					await change();
				}

				return pendingResponse(call);
			},
		);
	});

	test('keeps lost creation uncertain even when a matching draft appears on read-back', async () => {
		let sent = false;
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview({ ...startDraft, body: draft.body }), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(mutations(calls).length, 1);
				assert.ok(calls.at(-1)?.query.includes('ReviewPage'));
			},
			call => {
				if (call.mutation) {
					sent = true;
					throw new Error('lost');
				}

				return sent ? draftRead(call, [], []) : undefined;
			},
		);
	});

	test('withholds the snapshot when an unrelated comment changes after a summary save', async () => {
		let sent = false;
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(updateDraft), {
					ok: true,
					status: 'saved',
					reviewId: draft.id,
				});
				assert.equal(mutations(calls).length, 1);
			},
			call => {
				if (call.mutation) {
					sent = true;
					return { data: { change: { pullRequestReview: { ...savedReview, body: updateDraft.body } } } };
				}

				const changed = { ...draftComment, body: 'Other edit' };
				return sent
					? draftRead(call, [changed], [{ ...draftThread, comments: page([changed]) }], updateDraft.body)
					: pendingResponse(call);
			},
		);
	});
});

suite('IntegrationManager GitHub pending pull request reviews', () => {
	test('reads all draft comment pages, matching replies and outdated ranges by id', async () => {
		const second = { ...draftComment, id: 'DraftReply', body: 'Reply', replyTo: { id: root.id } };
		await fixture(
			async (manager, calls) => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.deepEqual(result.pendingReview, {
					...draft,
					commitSha: null,
					comments: [
						{
							...draft.comments[0],
							threadId: 'Range',
							line: null,
							side: 'LEFT',
							startSide: 'LEFT',
							originalStartLine: 2,
							isOutdated: true,
						},
						{ ...draft.comments[0], id: second.id, body: second.body, replyToId: root.id },
					],
				});
				assert.deepEqual(
					result.threads.map(t => t.comments.map(c => c.id)),
					[[root.id]],
				);
				assert.ok(
					calls.some(c => c.query.includes('... on PullRequestReview {') && c.variables.id === draft.id),
				);
			},
			({ query, variables }) => {
				if (query.includes('ReviewTarget')) {
					return targetData({
						pending: {
							nodes: [
								{
									...draftNode,
									commit: null,
									comments: { ...page([draftComment], 'more'), totalCount: 2 },
								},
							],
						},
					});
				}
				if (query.includes('items: reviewThreads(')) {
					return items(pr.id, [
						{ ...thread, comments: page([root, second]) },
						{
							...draftThread,
							id: 'Range',
							line: null,
							startLine: null,
							diffSide: 'LEFT',
							startDiffSide: 'LEFT',
							originalStartLine: 2,
							isOutdated: true,
						},
					]);
				}
				return variables.cursor === 'more' ? items(draft.id, [second]) : undefined;
			},
		);
	});
	test('submits the existing review by id, preserving the summary or sending its replacement', async () => {
		for (const [event, value, state] of [
			['approve', 'APPROVE', 'APPROVED'],
			['request-changes', 'REQUEST_CHANGES', 'CHANGES_REQUESTED'],
			['comment', 'COMMENT', 'COMMENTED'],
		] as const) {
			let sent = false;
			const body = event === 'request-changes' ? 'Please fix' : undefined;
			const published = { ...review, id: draft.id, state: state, body: body ?? draft.body };
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview({ ...finish, event: event, body: body });
					assert.ok(result.ok && result.status === 'submitted');
					assert.equal(result.commitSha, head);
					assert.equal(result.reviewId, draft.id);
					assert.equal(result.headChanged, false);
					assert.equal(result.snapshot?.reviews[0].body, published.body);
					assert.equal(result.snapshot?.pendingReview, undefined);
					assert.equal(mutations(calls).length, 1);
					assert.match(mutations(calls)[0].query, /submitPullRequestReview\(input:/);
					assert.deepEqual(mutations(calls)[0].variables.input, {
						pullRequestReviewId: draft.id,
						event: value,
						...(body && { body: body }),
					});
				},
				call => {
					if (call.mutation) {
						sent = true;
						return {
							data: {
								submitPullRequestReview: {
									pullRequestReview: {
										...published,
										pullRequest: { id: pr.id, headRefOid: head },
										comments: { totalCount: 1 },
									},
								},
							},
						};
					}
					if (!sent) return pendingResponse(call);
					if (call.query.includes('items: reviews(')) return items(pr.id, [published]);
					if (call.query.includes('items: reviewThreads(')) {
						return items(pr.id, [
							{ ...thread, comments: page([root, { ...draftComment, state: 'SUBMITTED' }]) },
						]);
					}
					return undefined;
				},
			);
		}
	});
	test('discards the exact draft on a closed PR and confirms absence independently', async () => {
		let sent = false;
		await fixture(
			async (manager, calls) => {
				const result = await manager.writePullRequestReview(discard);
				assert.ok(result.ok && result.status === 'discarded');
				assert.equal(result.reviewId, draft.id);
				assert.equal(result.snapshot?.viewerHasPendingReview, false);
				assert.equal(mutations(calls).length, 1);
				assert.match(mutations(calls)[0].query, /deletePullRequestReview\(input:/);
				assert.deepEqual(mutations(calls)[0].variables.input, { pullRequestReviewId: draft.id });
			},
			call => {
				if (call.mutation) {
					sent = true;
					return deleted;
				}
				if (sent) return undefined;
				if (call.query.includes('ReviewTarget')) return targetData({ pending: pending, state: 'CLOSED' });
				return pendingResponse(call);
			},
		);
	});
	test('refuses a stale head, foreign, replaced, submitted, missing or edited draft after loading anchors', async () => {
		for (const input of [finish, discard]) {
			for (const [change, reason] of [
				[{ headRefOid: base }, 'head-changed'],
				[{ id: 'other' }, 'not-found'],
				[{ pending: { nodes: [] } }, 'pending-review-changed'],
				...[
					{ id: 'replacement' },
					{ viewerDidAuthor: false },
					{ state: 'COMMENTED' },
					{ body: 'edited' },
					{ commit: { oid: base } },
					{ comments: { ...page([]), totalCount: 0 } },
					{ comments: { ...page([{ ...draftComment, body: 'edited' }]), totalCount: 1 } },
					{ comments: { ...page([{ ...draftComment, id: 'other' }]), totalCount: 1 } },
				].map(
					changes =>
						[{ pending: { nodes: [{ ...draftNode, ...changes }] } }, 'pending-review-changed'] as const,
				),
			] as const) {
				let reads = 0;
				await fixture(
					async (manager, calls) => {
						assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
						assert.equal(reads, 2);
						assert.equal(mutations(calls).length, 0);
					},
					call => {
						if (call.query.includes('ReviewTarget') && ++reads === 2) {
							return targetData({ pending: pending, ...change });
						}
						return pendingResponse(call);
					},
				);
			}
		}
	});
	test('revalidates the head and content on the last page before dispatch', async () => {
		const second = { ...draftComment, id: 'Second' };
		const expected = { ...draft, comments: [draft.comments[0], { ...draft.comments[0], id: second.id }] };
		for (const reason of ['head-changed', 'pending-review-changed']) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(
						await manager.writePullRequestReview({ ...discard, expectedPendingReview: expected }),
						{ ok: false, reason: reason },
					);
					assert.equal(calls.at(-1)?.variables.draftCursor, 'more');
					assert.match(calls.at(-1)?.query ?? '', /after: \$draftCursor/);
					assert.equal(mutations(calls).length, 0);
				},
				({ query, variables }) => {
					if (query.includes('items: reviewThreads(')) {
						return items(pr.id, [{ ...draftThread, comments: page([draftComment, second]) }]);
					}
					if (!query.includes('ReviewTarget')) return undefined;

					const last = variables.draftCursor === 'more';
					const comments = last ? page([{ ...second, body: 'Edited' }]) : page([draftComment], 'more');
					return targetData({
						headRefOid: last && reason === 'head-changed' ? base : head,
						pending: { nodes: [{ ...draftNode, comments: { ...comments, totalCount: 2 } }] },
					});
				},
			);
		}
	});
	test('permits a decision but never an empty comment on a textless pending review', async () => {
		const empty = { ...draft, body: '', comments: [] };
		await fixture(
			async (manager, calls) => {
				const input = { ...finish, expectedPendingReview: empty };
				assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'invalid-input' });
				assert.equal(calls.length, 1);
				assert.match(calls[0].query, /^query WriteViewer/);
				assert.equal(mutations(calls).length, 0);
				const result = await manager.writePullRequestReview({ ...input, event: 'request-changes' });
				assert.ok(result.ok && result.status === 'submitted');
				assert.equal(result.snapshot, undefined);
				assert.equal(mutations(calls).length, 1);
				assert.deepEqual(mutations(calls)[0].variables.input, {
					pullRequestReviewId: draft.id,
					event: 'REQUEST_CHANGES',
				});
			},
			({ query, mutation }) => {
				if (mutation) {
					const receipt = submitted(0, 'CHANGES_REQUESTED').data.addPullRequestReview.pullRequestReview;
					return { data: { submitPullRequestReview: { pullRequestReview: { ...receipt, id: draft.id } } } };
				}
				if (query.includes('ReviewTarget')) {
					return targetData({
						pending: { nodes: [{ ...draftNode, body: '', comments: { ...page([]), totalCount: 0 } }] },
					});
				}
				return undefined;
			},
		);
	});
	test('rejects changed anchors and blocks submitting an already outdated comment', async () => {
		await fixture(
			async (manager, calls) => {
				for (const input of [finish, discard]) {
					assert.deepEqual(await manager.writePullRequestReview(input), {
						ok: false,
						reason: 'pending-review-changed',
					});
				}
				const outdated = { ...draft, comments: [{ ...draft.comments[0], isOutdated: true }] };
				assert.deepEqual(await manager.writePullRequestReview({ ...finish, expectedPendingReview: outdated }), {
					ok: false,
					reason: 'invalid-anchor',
					commentIndex: 0,
				});
				assert.equal(mutations(calls).length, 0);
			},
			call =>
				call.query.includes('items: reviewThreads(')
					? items(pr.id, [{ ...draftThread, isOutdated: true }])
					: pendingResponse(call),
		);
	});
	test('pins the expected content before awaiting connection selection', async () => {
		await fixture(async (manager, calls) => {
			const copy = structuredClone(draft);
			copy.comments[0].body = 'Different';
			const result = manager.writePullRequestReview({ ...discard, expectedPendingReview: copy });
			copy.comments[0].body = draft.comments[0].body;
			assert.deepEqual(await result, { ok: false, reason: 'pending-review-changed' });
			assert.equal(mutations(calls).length, 0);
		}, pendingResponse);
	});
	test('refuses the wrong account, connection, review commit, author decision and installation', async () => {
		await fixture(
			async (manager, calls) => {
				for (const [input, reason] of [
					[{ ...discard, expectedLogin: 'different' }, 'account-mismatch'],
					[{ ...finish, connectionId: 'other' }, 'no-connection'],
					[{ ...finish, event: 'approve' }, 'forbidden'],
					[
						{
							...discard,
							providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
							domain: 'https://example.com',
						},
						'unsupported',
					],
					[{ ...finish, event: 'unknown' as never }, 'invalid-input'],
				] as const) {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
				}
				assert.equal(mutations(calls).length, 0);
			},
			call =>
				call.query.includes('ReviewTarget')
					? targetData({ pending: pending, viewerDidAuthor: true })
					: undefined,
		);
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(
					await manager.writePullRequestReview({
						...finish,
						expectedPendingReview: { ...draft, commitSha: base },
					}),
					{ ok: false, reason: 'head-changed' },
				);
				assert.equal(mutations(calls).length, 0);
			},
			call =>
				call.query.includes('ReviewTarget')
					? targetData({ pending: { nodes: [{ ...draftNode, commit: { oid: base } }] } })
					: undefined,
		);
	});
	test('never retries a refusal, lost response or mismatched receipt', async () => {
		for (const input of [finish, discard]) {
			for (const reason of ['forbidden', 'lost', 'mismatch']) {
				await fixture(
					async (manager, calls) => {
						assert.deepEqual(await manager.writePullRequestReview(input), {
							ok: false,
							reason: reason === 'forbidden' ? reason : 'outcome-unknown',
						});
						assert.equal(mutations(calls).length, 1);
					},
					call => {
						if (!call.mutation) return pendingResponse(call);
						if (reason === 'forbidden') return { errors: [{ type: 'FORBIDDEN', message: 'Cannot write' }] };
						if (reason === 'lost') throw new Error('lost');
						return {
							data: {
								[input === discard ? 'deletePullRequestReview' : 'submitPullRequestReview']: {
									pullRequestReview: { id: 'other', state: 'PENDING' },
								},
							},
						};
					},
				);
			}
		}
	});
	test('withholds the snapshot if a discarded review still appears pending or published', async () => {
		for (const published of [false, true]) {
			let sent = false;
			await fixture(
				async manager => {
					assert.deepEqual(await manager.writePullRequestReview(discard), {
						ok: true,
						status: 'discarded',
						reviewId: draft.id,
					});
				},
				call => {
					if (call.mutation) {
						sent = true;
						return deleted;
					}
					if (sent && published) {
						return call.query.includes('items: reviews(')
							? items(pr.id, [{ ...review, id: draft.id }])
							: undefined;
					}
					return pendingResponse(call);
				},
			);
		}
	});
});

suite('GitHub.com file review comments', () => {
	const fileThread = {
		...thread,
		subjectType: 'FILE',
		line: 1,
		originalLine: 1,
		comments: page([{ ...root, body: fileComment.body }]),
	};
	const fileSubmit = { ...submit, expectedBaseSha: base, comments: [fileComment] };
	const commented = { ...review, state: 'COMMENTED' };

	test('publishes a file and a range on the same path in one review and reads their subjects independently', async () => {
		const range = { ...inline, startLine: 2, startSide: 'RIGHT' } as const;
		const comment = { ...fileComment };
		await fixture(
			async (manager, calls) => {
				const writing = manager.writePullRequestReview({
					...fileSubmit,
					comments: [comment, { ...range, subjectType: 'LINE' }],
				});
				comment.body = 'Late change';
				const result = await writing;
				assert.ok(result.ok && result.status === 'submitted' && result.snapshot);
				assert.equal(result.commitSha, head);
				assert.equal(result.snapshot.capabilities.fileComment, true);
				assert.deepEqual(
					result.snapshot.threads.map(t => [t.subjectType, t.line]),
					[
						['LINE', 4],
						['FILE', 1],
					],
				);
				assert.ok(
					calls.some(c => c.query.includes('items: reviewThreads(') && c.query.includes('subjectType')),
				);
				assert.equal(calls.filter(c => c.path === `/repositories/10/compare/${base}...${head}`).length, 1);
				assert.deepEqual(
					mutations(calls).map(c => c.variables.input),
					[
						{
							pullRequestId: pr.id,
							event: 'COMMENT',
							commitOID: head,
							body: submit.body,
							threads: [{ path: fileComment.path, body: fileComment.body }, range],
						},
					],
				);
			},
			({ query, mutation }) => {
				if (mutation) return submitted(2);
				if (query.includes('items: reviews(')) return items(pr.id, [commented]);
				if (query.includes('items: reviewThreads(')) {
					return items(pr.id, [
						{
							...thread,
							id: 'Range',
							subjectType: 'LINE',
							startLine: 2,
							startDiffSide: 'RIGHT',
							comments: page([{ ...root, id: 'RangeRoot', body: inline.body }]),
						},
						fileThread,
					]);
				}
				return undefined;
			},
		);
	});

	test('accepts a binary, a pure rename and an omitted patch without a summary or coordinates', async () => {
		const files = [
			{ filename: 'image.png', status: 'added' },
			{ filename: 'new.ts', previous_filename: 'old.ts', status: 'renamed' },
			{ filename: 'large.ts', status: 'modified' },
		];
		await fixture(
			async (manager, calls) => {
				const comments = files.map(f => ({ ...fileComment, path: f.filename }));
				const result = await manager.writePullRequestReview({
					...fileSubmit,
					body: undefined,
					comments: comments,
				});
				assert.ok(result.ok && result.status === 'submitted' && result.snapshot);
				assert.deepEqual(
					mutations(calls).map(c => c.variables.input),
					[
						{
							pullRequestId: pr.id,
							event: 'COMMENT',
							commitOID: head,
							threads: files.map(f => ({ path: f.filename, body: fileComment.body })),
						},
					],
				);
				assert.deepEqual(
					await manager.writePullRequestReview({
						...fileSubmit,
						comments: [{ ...fileComment, path: 'old.ts' }],
					}),
					{ ok: false, reason: 'invalid-anchor', commentIndex: 0 },
				);
				assert.equal(mutations(calls).length, 1);
			},
			({ query, mutation, path }) => {
				if (path.includes('/compare/')) return { ...comparison, files: files };
				if (mutation) return submitted(3);
				if (query.includes('items: reviews(')) return items(pr.id, [{ ...commented, body: '' }]);
				if (query.includes('items: reviewThreads(')) {
					return items(
						pr.id,
						files.map(f => ({
							...fileThread,
							id: f.filename,
							path: f.filename,
							comments: page([{ ...root, id: `${f.filename}-root`, body: fileComment.body }]),
						})),
					);
				}
				return undefined;
			},
		);
	});

	test('fails closed on absent paths, conflicting coordinates and unknown subjects', async () => {
		await fixture(async (manager, calls) => {
			for (const invalid of [
				{ ...fileComment, path: 'absent' },
				{ ...fileComment, path: '' },
				{ ...fileComment, line: 1 },
				{ ...fileComment, side: 'RIGHT' },
				{ ...fileComment, startSide: 'LEFT' },
				{ ...fileComment, startLine: 1 },
				{ ...inline, subjectType: 'OTHER' },
			]) {
				assert.deepEqual(
					await manager.writePullRequestReview({
						...submit,
						comments: [inline, invalid as unknown as typeof inline],
					}),
					{ ok: false, reason: 'invalid-anchor', commentIndex: 1 },
				);
			}
			assert.deepEqual(
				await manager.writePullRequestReview({
					...addDraft,
					comment: fileComment,
				} as unknown as PullRequestReviewWriteOptions),
				{ ok: false, reason: 'invalid-input' },
			);
			assert.equal(mutations(calls).length, 0);
		});
	});

	test('reports an unverifiable path at the comparison limit', async () => {
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(fileSubmit), {
					ok: false,
					reason: 'invalid-anchor',
					commentIndex: 0,
					unverifiable: true,
				});
				assert.equal(mutations(calls).length, 0);
			},
			({ path }) =>
				path.includes('/compare/')
					? { ...comparison, files: Array.from({ length: 300 }, (_, i) => ({ filename: String(i) })) }
					: undefined,
		);
	});

	test('withholds the snapshot for a mismatched subject, path or text even with a matching count', async () => {
		for (const row of [
			{ ...fileThread, subjectType: 'LINE' },
			{ ...fileThread, path: 'different' },
			{ ...fileThread, comments: page([root]) },
		]) {
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview(fileSubmit);
					assert.ok(result.ok && result.status === 'submitted');
					assert.equal(result.snapshot, undefined);
					assert.equal(mutations(calls).length, 1);
				},
				({ query, mutation }) => {
					if (mutation) return submitted(1);
					if (query.includes('items: reviews(')) return items(pr.id, [commented]);
					if (query.includes('items: reviewThreads(')) return items(pr.id, [row]);
					return undefined;
				},
			);
		}
	});

	test('keeps an external FILE draft private and refuses a LINE anchor with the same coordinates', async () => {
		await fixture(
			async (manager, calls) => {
				const read = await manager.getPullRequestReviews(target);
				assert.ok(read.ok && read.pendingReview);
				assert.equal(read.pendingReview.comments[0].subjectType, 'FILE');
				assert.deepEqual(read.threads, []);
				assert.equal(read.capabilities.fileComment, false);
				assert.deepEqual(await manager.writePullRequestReview(fileSubmit), {
					ok: false,
					reason: 'pending-review',
				});
				const changed = {
					...read.pendingReview,
					comments: [{ ...read.pendingReview.comments[0], subjectType: 'LINE' as const }],
				};
				assert.deepEqual(await manager.writePullRequestReview({ ...discard, expectedPendingReview: changed }), {
					ok: false,
					reason: 'pending-review-changed',
				});
				assert.equal(mutations(calls).length, 0);
			},
			call => draftRead(call, [draftComment], [{ ...fileThread, comments: page([draftComment]) }]),
		);
	});

	test('never retries a rejected or uncertain file submission', async () => {
		for (const [response, reason] of [
			[{ errors: [{ type: 'FORBIDDEN', message: 'Policy denied' }] }, 'forbidden'],
			[
				{
					errors: [
						{ type: 'UNPROCESSABLE', message: 'User can only have one pending review per pull request' },
					],
				},
				'pending-review',
			],
			[submitted(0), 'outcome-unknown'],
			[undefined, 'outcome-unknown'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(fileSubmit), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 1);
				},
				({ mutation }) => {
					if (!mutation) return undefined;
					if (!response) throw new Error('connection lost');

					return response;
				},
			);
		}
	});
});

suite('IntegrationManager GitHub pull request reviews', () => {
	test('reads every review, thread and nested comment page, excluding pending content', async () => {
		await fixture(
			async (manager, calls) => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.equal(result.viewerHasPendingReview, true);
				assert.equal(result.threads[0].viewerCanReply, false);
				assert.deepEqual(result.capabilities, {
					approve: false,
					requestChanges: false,
					comment: false,
					fileComment: false,
				});
				assert.deepEqual(
					result.reviews.map(r => [r.id, r.state, r.commitSha, r.viewerCanDismiss]),
					[
						['Review', 'approved', head, true],
						['R2', 'dismissed', head, false],
					],
				);
				assert.deepEqual(
					result.threads.map(t => [t.id, t.isOutdated, t.comments.map(c => c.id)]),
					[
						['Thread', true, ['Comment', 'Reply']],
						['T2', false, ['Comment']],
					],
				);
				assert.equal(mutations(calls).length, 0);
			},
			({ query, variables }) => {
				if (query.includes('ReviewTarget')) {
					return targetData({ pending: pending });
				}
				if (query.includes('items: reviews(')) {
					return variables.cursor
						? items(pr.id, [{ ...review, id: 'R2', state: 'DISMISSED' }])
						: items(pr.id, [review, { ...review, ...draftNode }], 'reviews');
				}
				if (query.includes('items: reviewThreads(')) {
					return variables.cursor
						? items(pr.id, [{ ...thread, id: 'T2' }])
						: items(
								pr.id,
								[{ ...thread, isOutdated: true, line: null, comments: page([root], 'comments') }],
								'threads',
							);
				}
				if (variables.id === 'Thread' && variables.cursor === 'comments') {
					return items('Thread', [{ ...root, id: 'Reply' }, draftComment]);
				}

				return undefined;
			},
		);
	});
	test('rejects repeated cursors instead of exposing a partial snapshot', async () => {
		await fixture(
			async manager =>
				assert.deepEqual(await manager.getPullRequestReviews(target), { ok: false, reason: 'unknown' }),
			({ query }) => (query.includes('ReviewPage') ? items(pr.id, [], 'loop') : undefined),
		);
	});
	test('binds the login, connection, installation and canonical PR before dispatch', async () => {
		await fixture(async (manager, calls) => {
			const enterprise = { ...submit, providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise };
			assert.deepEqual(await manager.writePullRequestReview(enterprise), { ok: false, reason: 'unsupported' });
			assert.deepEqual(await manager.getPullRequestReviews(enterprise), { ok: false, reason: 'unsupported' });
			assert.equal(calls.length, 0);
			for (const [input, reason] of [
				[{ connectionId: 'other' }, 'no-connection'],
				[{ expectedLogin: 'other' }, 'account-mismatch'],
				[{ domain: 'https://elsewhere.test' }, 'invalid-input'],
				[{ number: 6 }, 'not-found'],
				[{ owner: 'elsewhere' }, 'not-found'],
			] as const) {
				assert.deepEqual(
					await manager.writePullRequestReview({ ...submit, comments: [fileComment], ...input }),
					{
						ok: false,
						reason: reason,
					},
				);
			}
			assert.equal(mutations(calls).length, 0);
		});
	});
	test('refuses another PR’s thread or review, including a matching node type', async () => {
		for (const input of [reply, dismiss]) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'not-found' });
					assert.equal(mutations(calls).length, 0);
				},
				({ query }) =>
					query.includes('ReviewTarget')
						? targetData({}, entity(input === reply ? thread : review, 'other'))
						: undefined,
			);
		}
	});
	test('rejects missing review text, missing SHA and blank messages', async () => {
		await fixture(async (manager, calls) => {
			for (const input of [
				{ ...submit, body: '' },
				{ ...submit, event: 'request-changes' as const, body: undefined, comments: [inline] },
				{ ...submit, expectedHeadSha: '' },
				{ ...reply, body: ' ' },
				{ ...dismiss, message: '' },
			]) {
				assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'invalid-input' });
			}
			assert.equal(mutations(calls).length, 0);
		});
	});
	test('blocks stale, closed, self-review and pending-review submissions', async () => {
		for (const [change, input, reason] of [
			[{ headRefOid: base }, submit, 'head-changed'],
			[{ state: 'CLOSED' }, submit, 'blocked'],
			[{ viewerDidAuthor: true }, { ...submit, event: 'approve' }, 'forbidden'],
			[{ viewerDidAuthor: true }, { ...submit, event: 'request-changes' }, 'forbidden'],
			[{ pending: { nodes: [{ viewerDidAuthor: true }] } }, submit, 'pending-review'],
			[{ pending: { nodes: [{ viewerDidAuthor: true }] } }, reply, 'pending-review'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
				({ query }) => (query.includes('ReviewTarget') ? targetData(change, entity(thread)) : undefined),
			);
		}
	});
	test('checks permissions and current thread state', async () => {
		for (const [input, row, reason] of [
			[reply, { ...thread, viewerCanReply: false }, 'forbidden'],
			[{ ...reply, action: 'resolve' }, { ...thread, viewerCanResolve: false }, 'forbidden'],
			[{ ...reply, action: 'unresolve' }, thread, 'blocked'],
			[dismiss, review, 'forbidden'],
			[dismiss, { ...review, state: 'COMMENTED' }, 'blocked'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
				({ query }) => (query.includes('ReviewTarget') ? targetData({}, entity(row), 'READ') : undefined),
			);
		}
	});
	test('identifies an invalid path, side, line or range by zero-based index', async () => {
		await fixture(async (manager, calls) => {
			for (const anchor of [
				{ path: 'missing' },
				{ line: 0 },
				{ line: 7 },
				{ side: 'LEFT', line: 1 },
				{ startLine: 2 },
				{ startSide: 'LEFT', startLine: 2 },
				{ startSide: 'RIGHT', startLine: 2, line: 13 },
				{ startSide: 'RIGHT', startLine: 4 },
			] as const) {
				assert.deepEqual(
					await manager.writePullRequestReview({ ...submit, comments: [inline, { ...inline, ...anchor }] }),
					{ ok: false, reason: 'invalid-anchor', commentIndex: 1 },
				);
			}
			assert.equal(mutations(calls).length, 0);
		});
	});
	test('distinguishes omitted patches and missing files at the comparison limit from invalid lines', async () => {
		for (const files of [
			[{ filename: inline.path }],
			Array.from({ length: 300 }, (_, i) => ({ filename: String(i) })),
		]) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview({ ...submit, comments: [inline] }), {
						ok: false,
						reason: 'invalid-anchor',
						commentIndex: 0,
						unverifiable: true,
					});
					assert.equal(mutations(calls).length, 0);
				},
				({ path }) => (path.includes('/compare/') ? { ...comparison, files: files } : undefined),
			);
		}
	});
	test('withholds the snapshot if inline threads have not appeared yet', async () => {
		await fixture(
			async manager => {
				const result = await manager.writePullRequestReview({
					...submit,
					event: 'approve',
					comments: [inline],
				});
				assert.ok(result.ok);
				assert.equal(result.snapshot, undefined);
			},
			({ query, mutation }) => {
				if (mutation) return submitted(1, 'APPROVED');
				return query.includes('items: reviewThreads(') ? items(pr.id, []) : undefined;
			},
		);
	});
	test('uses the live base when GitHub still reports the old PR base after a push', async () => {
		const tip = 'c'.repeat(40);
		await fixture(
			async (manager, calls) => {
				const reviews = await manager.getPullRequestReviews(target);
				assert.ok(reviews.ok);
				assert.equal(reviews.baseSha, tip);
				assert.deepEqual(await manager.getPullRequestDiff({ ...target, baseSha: base, headSha: head }), {
					ok: false,
					reason: 'stale-diff',
				});
				assert.deepEqual(
					await manager.writePullRequestReview({ ...submit, expectedBaseSha: base, comments: [inline] }),
					{ ok: false, reason: 'base-changed' },
				);
				assert.equal(mutations(calls).length, 0);
				const fresh = await manager.getPullRequestDiff({ ...target, baseSha: tip, headSha: head });
				assert.ok(fresh.ok && fresh.complete);
				assert.deepEqual(
					calls.filter(call => call.path.includes('/compare/')).map(call => call.path),
					[`/repositories/10/compare/${tip}...${head}`],
				);
			},
			({ query, path }) => {
				if (query.includes('ReviewTarget')) {
					assert.match(query, /baseRef\s*\{\s*target\s*\{\s*oid/);
					return targetData({ changedFiles: 1, baseRef: { target: { oid: tip } } });
				}
				if (path.includes('/compare/')) {
					return {
						base_commit: { sha: tip },
						files: [
							{ filename: inline.path, status: 'modified', patch: patch, additions: 3, deletions: 2 },
						],
					};
				}
				return undefined;
			},
		);
	});
	test('rechecks head, base and state after comparing immutable commits', async () => {
		for (const [changed, reason] of [
			[{ headRefOid: base }, 'head-changed'],
			[{ baseRefOid: head }, 'base-changed'],
			[{ baseRef: { target: { oid: head } } }, 'base-changed'],
			[{ baseRef: null }, 'base-changed'],
			[{ headRef: { target: { oid: base } } }, 'head-changed'],
			[{ headRef: null }, 'head-changed'],
			[{ state: 'MERGED' }, 'blocked'],
			[{ pending: pending }, 'pending-review'],
			[{ id: 'PR_other' }, 'not-found'],
		] as const) {
			let compared = false;
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(
						await manager.writePullRequestReview({ ...submit, comments: [inline, fileComment] }),
						{
							ok: false,
							reason: reason,
						},
					);
					assert.equal(mutations(calls).length, 0);
				},
				({ path, query }) => {
					if (path === `/repositories/10/compare/${base}...${head}`) {
						compared = true;
					}
					return compared && query.includes('ReviewTarget') ? targetData(changed) : undefined;
				},
			);
		}
	});
	test('sends one atomic review, preserving the approved range, deletion and SHA despite caller edits', async () => {
		const comments = [
			{ ...inline, startLine: 2, startSide: 'RIGHT' as const },
			{ ...inline, line: 2, side: 'LEFT' as const },
		];
		const expected = structuredClone(comments);
		await fixture(
			async (manager, calls) => {
				const writing = manager.writePullRequestReview({ ...submit, comments: comments });
				comments.reverse();
				const result = await writing;
				assert.ok(result.ok && result.status === 'submitted');
				assert.equal(result.commitSha, head);
				assert.equal(result.headChanged, true);
				assert.equal(mutations(calls).length, 1);
				assert.deepEqual(mutations(calls)[0].variables.input, {
					pullRequestId: pr.id,
					event: 'COMMENT',
					commitOID: head,
					body: submit.body,
					threads: expected,
				});
			},
			({ mutation }) => (mutation ? submitted(2, 'COMMENTED', base) : undefined),
		);
	});
	test('submits each event and confirms a snapshot only for a matching read-back', async () => {
		for (const [event, wire, state] of [
			['approve', 'APPROVE', 'APPROVED'],
			['request-changes', 'REQUEST_CHANGES', 'CHANGES_REQUESTED'],
			['comment', 'COMMENT', 'COMMENTED'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview({ ...submit, event: event });
					assert.ok(result.ok && result.status === 'submitted');
					assert.equal(result.reviewId, 'Review');
					assert.equal(result.snapshot?.reviews[0].id, 'Review');
					assert.equal(mutations(calls).length, 1);
					assert.deepEqual(mutations(calls)[0].variables.input, {
						pullRequestId: pr.id,
						event: wire,
						commitOID: head,
						body: submit.body,
					});
				},
				({ query, mutation }) => {
					if (mutation) return submitted(0, state);
					if (query.includes('items: reviewThreads(')) return items(pr.id, []);
					return query.includes('items: reviews(') ? items(pr.id, [{ ...review, state: state }]) : undefined;
				},
			);
		}
	});
	test('posts replies to the numeric root, including on an outdated thread', async () => {
		await fixture(
			async (manager, calls) => {
				const result = await manager.writePullRequestReview(reply);
				assert.ok(result.ok && result.status === 'replied');
				assert.equal(result.commentId, 'Reply');
				assert.equal(result.snapshot, undefined);
				assert.equal(mutations(calls).length, 1);
				assert.equal(mutations(calls)[0].path, '/repositories/10/pulls/5/comments/4904610438/replies');
				assert.deepEqual(mutations(calls)[0].variables, { body: reply.body });
			},
			({ query, mutation }) => {
				if (query.includes('ReviewTarget')) return targetData({}, entity({ ...thread, isOutdated: true }));
				return mutation
					? { node_id: 'Reply', in_reply_to_id: 4904610438, pull_request_review_id: 55 }
					: undefined;
			},
		);
	});
	test('resolves and reopens by thread ID, with a matching read-back', async () => {
		for (const resolve of [true, false]) {
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview({
						...target,
						threadId: 'Thread',
						action: resolve ? 'resolve' : 'unresolve',
					});
					assert.ok(result.ok && result.status === (resolve ? 'resolved' : 'unresolved'));
					assert.equal(result.snapshot?.threads[0].isResolved, resolve);
					assert.equal(mutations(calls).length, 1);
					assert.ok(
						mutations(calls)[0].query.includes(
							resolve ? 'change: resolveReviewThread' : 'change: unresolveReviewThread',
						),
					);
					assert.deepEqual(mutations(calls)[0].variables.input, { threadId: 'Thread' });
				},
				({ query, mutation }) => {
					if (query.includes('ReviewTarget')) {
						return targetData(
							{},
							entity({ ...thread, isResolved: !resolve, viewerCanUnresolve: !resolve }),
						);
					}
					if (mutation) return { data: { change: { thread: { id: 'Thread', isResolved: resolve } } } };
					return query.includes('items: reviewThreads(')
						? items(pr.id, [{ ...thread, isResolved: resolve }])
						: undefined;
				},
			);
		}
	});
	test('dismisses by ID and reconciles a lost dismissal response', async () => {
		for (const lost of [true, false]) {
			await fixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview(dismiss);
					assert.ok(result.ok && result.status === 'dismissed');
					assert.equal(result.snapshot?.reviews[0].state, 'dismissed');
					assert.equal(mutations(calls).length, 1);
					assert.deepEqual(mutations(calls)[0].variables.input, {
						pullRequestReviewId: 'Review',
						message: 'Fixed',
					});
				},
				({ query, mutation }) => {
					if (mutation) {
						if (lost) throw new Error('lost');
						return {
							data: {
								dismissPullRequestReview: { pullRequestReview: { id: 'Review', state: 'DISMISSED' } },
							},
						};
					}
					return query.includes('items: reviews(')
						? items(pr.id, [{ ...review, state: 'DISMISSED' }])
						: undefined;
				},
			);
		}
	});
	test('distinguishes branch policy, rate limiting, pending races and uncertain results without retry', async () => {
		for (const [input, response, reason] of [
			[dismiss, { errors: [{ type: 'FORBIDDEN', message: 'Protected branch' }] }, 'forbidden'],
			[submit, { errors: [{ type: 'RATE_LIMITED', message: 'Limit' }] }, 'rate-limit'],
			[
				submit,
				{
					errors: [
						{ type: 'UNPROCESSABLE', message: 'User can only have one pending review per pull request' },
					],
				},
				'pending-review',
			],
			[submit, Response.json({ message: 'Lost' }, { status: 503 }), 'outcome-unknown'],
			[submit, { data: { addPullRequestReview: null } }, 'outcome-unknown'],
			[submit, submitted(0, 'PENDING'), 'outcome-unknown'],
			[reply, undefined, 'outcome-unknown'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 1);
					if (reason === 'outcome-unknown') {
						assert.ok(calls.at(-1)?.query.includes('ReviewPage'));
					}
				},
				({ mutation }) => {
					if (!mutation) return undefined;
					if (!response) throw new Error('connection lost');

					return response;
				},
			);
		}
	});
	test('keeps the receipt when the read-back fails, lags, or the credential changes', async () => {
		for (const mode of ['failure', 'lag', 'changed']) {
			let change: () => Promise<boolean>;
			await fixture(
				async (manager, calls, replace) => {
					change = replace;
					const result = await manager.writePullRequestReview(submit);
					assert.ok(result.ok);
					assert.equal(result.snapshot, undefined);
					assert.equal(result.credentialChanged, mode === 'changed' ? true : undefined);
					assert.equal(mutations(calls).length, 1);
				},
				async ({ query, mutation }) => {
					if (mutation && mode === 'changed') {
						await change();
					}
					if (query.includes('items: reviews(')) {
						return mode === 'failure'
							? Response.json({ message: 'Bad credentials' }, { status: 401 })
							: items(pr.id, []);
					}

					return undefined;
				},
			);
		}
	});
	test('on closed and merged pull requests only thread actions remain available', async () => {
		for (const state of ['CLOSED', 'MERGED']) {
			await fixture(
				async (manager, calls) => {
					const result = await manager.getPullRequestReviews(target);
					assert.ok(result.ok);
					assert.deepEqual(result.capabilities, {
						approve: false,
						requestChanges: false,
						comment: false,
						fileComment: false,
					});
					assert.equal(result.reviews[0].viewerCanDismiss, false);
					assert.equal(result.threads[0].viewerCanReply, true);
					assert.equal(result.threads[0].viewerCanResolve, true);
					for (const input of [submit, dismiss]) {
						assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'blocked' });
					}
					assert.equal(mutations(calls).length, 0);
					const posted = await manager.writePullRequestReview(reply);
					assert.ok(posted.ok && posted.status === 'replied');
					assert.equal(mutations(calls).length, 1);
				},
				({ query, mutation, variables }) => {
					if (query.includes('ReviewTarget')) {
						return targetData(
							{ state: state },
							variables.entityId === 'Review' ? entity(review) : entity(thread),
						);
					}
					if (mutation) return { node_id: 'Reply', in_reply_to_id: 4904610438, pull_request_review_id: 55 };
					return undefined;
				},
			);
		}
	});
	test('a read-only repository disables thread actions even with positive viewer flags', async () => {
		await fixture(
			async (manager, calls) => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.equal(result.threads[0].viewerCanReply, false);
				assert.equal(result.threads[0].viewerCanResolve, false);
				assert.equal(result.threads[1].viewerCanUnresolve, false);
				assert.deepEqual(await manager.writePullRequestReview(reply), { ok: false, reason: 'blocked' });
				assert.equal(mutations(calls).length, 0);
			},
			({ query }) => {
				if (query.includes('items: reviewThreads(')) {
					return items(pr.id, [thread, { ...thread, id: 'T2', isResolved: true, viewerCanUnresolve: true }]);
				}
				if (!query.includes('ReviewTarget')) return undefined;

				const response = targetData({}, entity(thread));
				response.data.repository.isArchived = true;
				return response;
			},
		);
	});
	test('clears single-line start coordinates and preserves multiline ranges', async () => {
		await fixture(
			async manager => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.deepEqual(
					result.threads.map(t => [t.startLine, t.originalStartLine, t.startSide]),
					[
						[null, null, null],
						[2, 1, 'RIGHT'],
					],
				);
			},
			({ query }) =>
				query.includes('items: reviewThreads(')
					? items(pr.id, [
							{ ...thread, startLine: 4, originalStartLine: 4 },
							{ ...thread, id: 'T2', startLine: 2, originalStartLine: 1, startDiffSide: 'RIGHT' },
						])
					: undefined,
		);
	});
	test('keeps an unknown dismissal permission distinct from a denial', async () => {
		await fixture(
			async manager => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.equal(result.reviews[0].viewerCanDismiss, undefined);
			},
			({ query }) => (query.includes('ReviewTarget') ? targetData({}, undefined, null) : undefined),
		);
	});
	test('rejects a thread ID passed as a review even on the right pull request', async () => {
		await fixture(async (manager, calls) => {
			assert.deepEqual(await manager.writePullRequestReview({ ...dismiss, reviewId: thread.id }), {
				ok: false,
				reason: 'not-found',
			});
			assert.equal(mutations(calls).length, 0);
		});
	});
	test('fails the whole read on a null node in a later page', async () => {
		await fixture(
			async manager => {
				assert.deepEqual(await manager.getPullRequestReviews(target), { ok: false, reason: 'unknown' });
			},
			({ query, variables }) =>
				query.includes('items: reviews(')
					? variables.cursor
						? items(pr.id, [null])
						: items(pr.id, [review], 'next')
					: undefined,
		);
	});
	test('a REST reply rejected by a concurrent pending review is never resent', async () => {
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(reply), { ok: false, reason: 'pending-review' });
				assert.equal(mutations(calls).length, 1);
			},
			({ mutation }) =>
				mutation
					? Response.json(
							{
								message: 'Validation Failed',
								errors: [
									{
										resource: 'PullRequestReview',
										code: 'custom',
										field: 'user_id',
										message: 'user_id can only have one pending review per pull request',
									},
								],
							},
							{ status: 422 },
						)
					: undefined,
		);
	});
	test('partial GraphQL data overrides a clean refusal and triggers reconciliation', async () => {
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(submit), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(mutations(calls).length, 1);
				assert.ok(calls.at(-1)?.query.includes('ReviewPage'));
			},
			({ mutation }) =>
				mutation
					? {
							data: { addPullRequestReview: { pullRequestReview: { id: 'Review', comments: null } } },
							errors: [{ type: 'FORBIDDEN', message: 'Cannot read comments' }],
						}
					: undefined,
		);
	});
	test('a mutation 401 does not retry with a refreshed credential', async () => {
		await fixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(submit), { ok: false, reason: 'no-connection' });
				assert.equal(mutations(calls).length, 1);
			},
			({ mutation }) => (mutation ? Response.json({ message: 'Bad credentials' }, { status: 401 }) : undefined),
		);
	});
	test('reconciles lost resolve and reopen responses on a merged pull request', async () => {
		for (const resolve of [true, false]) {
			let resolved = !resolve;
			await fixture(
				async (manager, calls) => {
					const before = await manager.getPullRequestReviews(target);
					assert.ok(before.ok);
					assert.equal(before.threads[0].viewerCanResolve, resolve);
					assert.equal(before.threads[0].viewerCanUnresolve, !resolve);
					const result = await manager.writePullRequestReview({
						...target,
						threadId: thread.id,
						action: resolve ? 'resolve' : 'unresolve',
					});
					assert.ok(result.ok && result.status === (resolve ? 'resolved' : 'unresolved'));
					assert.equal(result.snapshot?.threads[0].isResolved, resolve);
					assert.equal(mutations(calls).length, 1);
				},
				({ query, mutation }) => {
					const current = {
						...thread,
						isResolved: resolved,
						viewerCanResolve: !resolved,
						viewerCanUnresolve: resolved,
					};
					if (query.includes('ReviewTarget')) return targetData({ state: 'MERGED' }, entity(current));
					if (mutation) {
						resolved = resolve;
						throw new Error('lost response');
					}
					return query.includes('items: reviewThreads(') ? items(pr.id, [current]) : undefined;
				},
			);
		}
	});
	test('reports a head change first seen during the independent read', async () => {
		let sent = false;
		await fixture(
			async manager => {
				const result = await manager.writePullRequestReview({ ...submit, event: 'approve' });
				assert.ok(result.ok && result.status === 'submitted');
				assert.equal(result.headChanged, true);
				assert.equal(result.commitSha, head);
				assert.equal(result.snapshot?.pullRequest.headSha, base);
			},
			({ query, mutation }) => {
				if (mutation) {
					sent = true;
					return submitted(0, 'APPROVED');
				}
				if (sent && query.includes('ReviewTarget')) return targetData({ headRefOid: base });
				return query.includes('items: reviewThreads(') ? items(pr.id, []) : undefined;
			},
		);
	});
	test('refuses dispatch when the credential changes during the final target read', async () => {
		let change: () => Promise<boolean>;
		await fixture(
			async (manager, calls, replace) => {
				change = replace;
				assert.deepEqual(await manager.writePullRequestReview(submit), { ok: false, reason: 'no-connection' });
				assert.equal(mutations(calls).length, 0);
			},
			async ({ query }) => {
				if (query.includes('ReviewTarget')) {
					await change();
				}
				return undefined;
			},
		);
	});
});

const domain = 'https://ghe.example.test:8443';
const otherDomain = 'https://other.example.test';
const installation = { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, domain: domain };
const enterpriseTarget = { ...target, ...installation };
const enterpriseSubmit = { ...submit, ...installation };
const enterpriseReply = { ...reply, ...installation };
const resolveThread = { ...enterpriseTarget, action: 'resolve', threadId: thread.id } as const;
const unsupported = { ok: false, reason: 'unsupported' };
const enterpriseUrl = pr.url.replace('https://github.com', domain);

function enterpriseFixture(run: Parameters<typeof fixture>[0], missing = '', override?: Parameters<typeof fixture>[1]) {
	const members = (scope: string, values: string) =>
		values
			.split(' ')
			.filter(name => name !== missing && `${scope}.${name}` !== missing)
			.map(name => ({ name: name }));
	const fields = (scope: string, values: string) => ({ fields: members(scope, values) });
	const input = (scope: string, values: string) => ({ inputFields: members(scope, values) });
	return fixture(
		run,
		async call => {
			if (call.origin !== domain && call.origin !== otherDomain) return undefined;

			const result = await override?.(call);
			if (result) return result;

			const { query, path, variables } = call;
			const url = pr.url.replace('https://github.com', call.origin);
			const row = { ...thread, comments: page([{ ...root, url: url }]) };
			const decision = { ...review, url: url };
			if (query.includes('query ReviewOperations')) {
				return {
					data: {
						mutation: fields(
							'mutation',
							'addPullRequestReview resolveReviewThread unresolveReviewThread dismissPullRequestReview',
						),
						pr: fields('pr', 'viewerDidAuthor baseRefOid'),
						submit: input('submit', 'event body commitOID threads pullRequestId'),
						inline: input('inline', 'path line side startLine startSide body'),
						event: { enumValues: members('enumValues', 'APPROVE COMMENT REQUEST_CHANGES') },
					},
				};
			}
			if (query.includes('query ReviewObjects')) {
				return {
					data: {
						repository: fields('repository', 'databaseId viewerPermission'),
						comment: fields('comment', 'replyTo fullDatabaseId'),
						resolve: input('resolve', 'threadId'),
						unresolve: input('unresolve', 'threadId'),
					},
				};
			}
			if (query.includes('query ReviewEntities')) {
				return {
					data: {
						thread: fields(
							'thread',
							'pullRequest comments line originalLine startLine originalStartLine diffSide startDiffSide isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve',
						),
						review: fields('review', 'pullRequest comments'),
						dismiss: input('dismiss', 'message pullRequestReviewId'),
					},
				};
			}
			if (query.startsWith('query ReviewTarget')) {
				const response = targetData(
					{ url: url },
					variables.entityId === review.id ? entity(decision) : entity(row),
				);
				return {
					data: {
						...response.data,
						repository: {
							...response.data.repository,
							fullDatabaseId: undefined,
							databaseId: missing === 'databaseId' ? undefined : 10,
						},
					},
				};
			}
			if (query.startsWith('query ReviewPage')) {
				return items(pr.id, query.includes('items: reviews(') ? [decision] : [row]);
			}
			if (path === '/api/v3/repositories/10') return { node_id: identity.id };
			if (path === '/api/v3/repositories/10/pulls/comments/4904610438') return { node_id: root.id };
			if (path.endsWith('/replies')) {
				return { node_id: 'reply', in_reply_to_id: 4904610438, pull_request_review_id: 1 };
			}
			if (query.includes('mutation ChangeReviewThread')) {
				return { data: { change: { thread: { id: thread.id, isResolved: true } } } };
			}
			if (query.includes('mutation DismissReview')) {
				return {
					data: { dismissPullRequestReview: { pullRequestReview: { id: review.id, state: 'DISMISSED' } } },
				};
			}
			return undefined;
		},
		domain,
	);
}

suite('IntegrationManager GitHub Enterprise Server reviews', () => {
	test('pins discovery, comparison, dispatch and confirmation to the selected installation', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				const read = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(read.ok);
				assert.equal(read.pullRequest.domain, domain);
				assert.equal(read.capabilities.fileComment, false);
				assert.deepEqual(
					await manager.writePullRequestReview({ ...enterpriseSubmit, comments: [fileComment] }),
					unsupported,
				);
				assert.equal(mutations(calls).length, 0);
				assert.deepEqual(read.supportedActions, {
					approve: true,
					requestChanges: true,
					comment: true,
					inline: true,
					reply: true,
					resolve: true,
					unresolve: true,
					dismiss: true,
				});
				assert.equal(read.threads[0].viewerCanReply, true);
				const result = await manager.writePullRequestReview({ ...enterpriseSubmit, comments: [inline] });
				assert.ok(result.ok && result.status === 'submitted');
				assert.equal(result.snapshot, undefined);
				assert.ok(calls.some(c => c.path === `/api/v3/repositories/10/compare/${base}...${head}`));
				const posted = await manager.writePullRequestReview(enterpriseReply);
				assert.ok(posted.ok && posted.status === 'replied');
				assert.equal(mutations(calls)[1].path, '/api/v3/repositories/10/pulls/5/comments/4904610438/replies');
				assert.equal(mutations(calls).length, 2);
				for (const call of calls.filter(c => c.query.includes('__type('))) {
					assert.ok((call.query.match(/\bfields\b/g) ?? []).length <= 2);
				}
			},
			'',
			call => (call.query.includes('mutation SubmitReview') ? submitted(1) : undefined),
		);
	});

	const inlineSubmit = { ...enterpriseSubmit, comments: [inline] };
	const unresolveThread = { ...resolveThread, action: 'unresolve' } as const;
	const dismissReview = { ...dismiss, ...installation };
	for (const [missing, key, write] of [
		['addPullRequestReview', 'comment', enterpriseSubmit],
		['submit.event', 'comment', enterpriseSubmit],
		['submit.body', 'comment', enterpriseSubmit],
		['submit.pullRequestId', 'comment', enterpriseSubmit],
		['review.comments', 'comment', enterpriseSubmit],
		['review.pullRequest', 'dismiss', dismissReview],
		['APPROVE', 'approve', { ...enterpriseSubmit, event: 'approve' }],
		['COMMENT', 'comment', enterpriseSubmit],
		['baseRefOid', 'inline', inlineSubmit],
		['inline.path', 'inline', inlineSubmit],
		['inline.line', 'inline', inlineSubmit],
		['inline.side', 'inline', inlineSubmit],
		['inline.startLine', 'inline', inlineSubmit],
		['inline.startSide', 'inline', inlineSubmit],
		['inline.body', 'inline', inlineSubmit],
		['replyTo', 'reply', enterpriseReply],
		['thread.pullRequest', 'reply', enterpriseReply],
		['thread.comments', 'resolve', resolveThread],
		['resolve.threadId', 'resolve', resolveThread],
		['unresolve.threadId', 'unresolve', unresolveThread],
		['viewerCanUnresolve', 'unresolve', unresolveThread],
		['dismiss.message', 'dismiss', dismissReview],
		['dismiss.pullRequestReviewId', 'dismiss', dismissReview],
		['commitOID', 'comment', enterpriseSubmit],
		['threads', 'inline', inlineSubmit],
		['databaseId', 'inline', inlineSubmit],
		['fullDatabaseId', 'reply', enterpriseReply],
		['viewerCanReply', 'reply', enterpriseReply],
		['viewerCanResolve', 'resolve', resolveThread],
		['resolveReviewThread', 'resolve', resolveThread],
		['unresolveReviewThread', 'unresolve', unresolveThread],
		['dismissPullRequestReview', 'dismiss', dismissReview],
		['viewerPermission', 'dismiss', dismissReview],
		['viewerDidAuthor', 'approve', { ...enterpriseSubmit, event: 'approve' }],
		['REQUEST_CHANGES', 'requestChanges', { ...enterpriseSubmit, event: 'request-changes' }],
	] as const) {
		test(`isolates missing ${missing}`, async () => {
			await enterpriseFixture(async (manager, calls) => {
				const read = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(read.ok);
				assert.equal(read.supportedActions?.[key], false);
				assert.equal(
					read.supportedActions?.[key === 'resolve' || key === 'reply' ? 'comment' : 'resolve'],
					true,
				);
				assert.deepEqual(await manager.writePullRequestReview(write), unsupported);
				assert.equal(mutations(calls).length, 0);
			}, missing);
		});
	}

	test('retries only reads for a broken optional resolver and omits unavailable coordinates', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				const read = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(read.ok);
				assert.equal(read.supportedActions?.resolve, false);
				assert.equal(read.threads[0].viewerCanResolve, false);
				assert.equal(read.threads[0].viewerCanReply, true);
				assert.equal(
					calls.some(c => c.query.includes('items: reviewThreads') && c.query.includes('startLine')),
					false,
				);
				assert.deepEqual(await manager.writePullRequestReview(resolveThread), unsupported);
				assert.equal(mutations(calls).length, 0);
			},
			'startLine',
			call =>
				call.query.includes('viewerCanResolve')
					? {
							errors: [
								{
									message: 'broken resolver',
									path: call.query.includes('ReviewTarget')
										? ['entity', 'viewerCanResolve']
										: ['node', 'items', 'nodes', 0, 'viewerCanResolve'],
								},
							],
						}
					: undefined,
		);
	});

	test('does not send an unproven reply or fall back from repository ID comparison', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				const read = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(read.ok);
				assert.equal(read.supportedActions?.reply, false);
				assert.equal(read.supportedActions?.inline, false);
				assert.deepEqual(await manager.writePullRequestReview(enterpriseReply), unsupported);
				assert.deepEqual(
					await manager.writePullRequestReview({ ...enterpriseSubmit, comments: [inline] }),
					unsupported,
				);
				assert.equal(mutations(calls).length, 0);
				assert.ok((await manager.writePullRequestReview(enterpriseSubmit)).ok);
			},
			'',
			call =>
				call.path.startsWith('/api/v3/') ? Response.json({ message: 'Not found' }, { status: 404 }) : undefined,
		);
	});

	test('rejects stale connections, accounts and origins before dispatch', async () => {
		await enterpriseFixture(async (manager, calls) => {
			for (const [changes, reason] of [
				[{ domain: 'https://api.github.com' }, 'invalid-input'],
				[{ domain: 'https://ghe.example.test' }, 'no-connection'],
				[{ connectionId: 'wrong' }, 'no-connection'],
				[{ expectedLogin: 'wrong' }, 'account-mismatch'],
			] as const) {
				assert.deepEqual(await manager.writePullRequestReview({ ...enterpriseSubmit, ...changes }), {
					ok: false,
					reason: reason,
				});
			}
			assert.equal(mutations(calls).length, 0);
		});
		for (const change of [{ url: pr.url }, { id: 'other' }]) {
			await enterpriseFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(enterpriseSubmit), {
						ok: false,
						reason: 'not-found',
					});
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call =>
					call.query.includes('query ReviewTarget')
						? targetData({ url: enterpriseUrl, ...change })
						: undefined,
			);
		}
	});

	test('checks credential changes before dispatch and suppresses stale snapshots afterwards', async () => {
		for (const phase of ['target', 'mutation']) {
			let change: () => Promise<boolean>;
			await enterpriseFixture(
				async (manager, calls, replace) => {
					change = replace;
					const result = await manager.writePullRequestReview(enterpriseSubmit);
					if (phase === 'target') {
						assert.deepEqual(result, { ok: false, reason: 'no-connection' });
						assert.equal(mutations(calls).length, 0);
					} else {
						assert.ok(result.ok && result.credentialChanged);
						assert.equal(result.snapshot, undefined);
						assert.equal(mutations(calls).length, 1);
					}
				},
				'',
				async call => {
					if (phase === 'target' ? call.query.startsWith('query ReviewTarget') : call.mutation) {
						await change();
					}
					return undefined;
				},
			);
		}
	});

	test('retains the confirmed receipt after a failed REST capability read-back', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				const result = await manager.writePullRequestReview({ ...enterpriseSubmit, event: 'approve' });
				assert.ok(result.ok && result.status === 'submitted');
				assert.equal(result.snapshot?.supportedActions?.reply, false);
				assert.equal(mutations(calls).length, 1);
			},
			'',
			call => {
				if (call.mutation) return submitted(0, 'APPROVED');
				if (call.path === '/api/v3/repositories/10') {
					return Response.json({ message: 'Unauthorized' }, { status: 401 });
				}
				return call.query.includes('items: reviewThreads') ? items(pr.id, []) : undefined;
			},
		);
	});

	test('rejects a replaced root after checking the repository ID route', async () => {
		let reads = 0;
		await enterpriseFixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(enterpriseReply), {
					ok: false,
					reason: 'not-found',
				});
				assert.equal(reads, 2);
				assert.equal(mutations(calls).length, 0);
			},
			'',
			call => {
				if (!call.query.startsWith('query ReviewTarget') || ++reads !== 2) return undefined;

				const changed = { ...thread, comments: page([{ ...root, id: 'other', url: enterpriseUrl }]) };
				return targetData({ url: enterpriseUrl }, entity(changed));
			},
		);
	});

	test('isolates identical GitHub.com and GHES pull requests on the same manager', async () => {
		await enterpriseFixture(async (manager, calls) => {
			const cloud = await manager.getPullRequestReviews(target);
			const cloudCalls = calls.splice(0);
			assert.ok(cloudCalls.length > 0);
			for (const call of cloudCalls) {
				assert.equal(call.origin, 'https://api.github.com');
				assert.equal(call.path, '/graphql');
				assert.match(call.auth ?? '', /token-cloud$/);
				assert.ok(!call.query.includes('__type('));
			}
			const server = await manager.getPullRequestReviews(enterpriseTarget);
			assert.ok(cloud.ok && server.ok);
			assert.equal('supportedActions' in cloud, false);
			assert.equal(cloud.pullRequest.url, pr.url);
			assert.equal(server.pullRequest.url, enterpriseUrl);
			assert.ok(server.supportedActions?.reply);

			assert.ok(calls.filter(call => call.query.includes('__type(')).every(call => call.origin === domain));
		});
	});

	test('isolates writes to identical pull requests on two GHES installations', async () => {
		await enterpriseFixture(async (manager, calls, _replace, store) => {
			await store('token-other', otherDomain, 'other');
			const other = await manager.writePullRequestReview({
				...enterpriseSubmit,
				domain: otherDomain,
				connectionId: 'other',
			});
			assert.ok(other.ok && other.status === 'submitted');
			assert.equal(mutations(calls).length, 1);
			for (const call of calls.splice(0)) {
				assert.equal(call.origin, otherDomain);
				assert.match(call.auth ?? '', /token-other$/);
				assert.equal(call.redirect, 'error');
			}

			const selected = await manager.writePullRequestReview(enterpriseSubmit);
			assert.ok(selected.ok && selected.status === 'submitted');
			assert.equal(mutations(calls).length, 1);
		});
	});

	for (const field of [
		'line',
		'startLine',
		'originalLine',
		'originalStartLine',
		'diffSide',
		'startDiffSide',
		'isOutdated',
	]) {
		test(`reads threads without ${field}`, async () => {
			await enterpriseFixture(async (manager, calls) => {
				const result = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(result.ok && result.supportedActions);
				assert.ok(Object.values(result.supportedActions).every(Boolean));
				assert.equal(result.threads.length, 1);
				const selection = calls.find(call => call.query.includes('items: reviewThreads'))?.query;
				assert.ok(selection);
				assert.ok(!selection.split(/\W+/).includes(field));
			}, `thread.${field}`);
		});
	}

	for (const mode of ['error', 'null']) {
		test(`keeps a minimal conversation with ${mode} introspection`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					const result = await manager.getPullRequestReviews(enterpriseTarget);
					assert.ok(result.ok && result.supportedActions);
					assert.ok(Object.values(result.supportedActions).every(value => !value));
					assert.equal(result.threads[0].comments[0].id, root.id);
					assert.equal(result.reviews[0].id, review.id);
					assert.deepEqual(await manager.writePullRequestReview(enterpriseSubmit), unsupported);
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call => {
					if (!call.query.includes('__type(')) return undefined;
					return mode === 'error'
						? { errors: [{ type: 'INTROSPECTION_LIMIT_EXCEEDED', message: 'Limit exceeded' }] }
						: {
								data: {
									mutation: null,
									pr: null,
									submit: null,
									inline: null,
									event: null,
									repository: null,
									comment: null,
									resolve: null,
									unresolve: null,
									thread: null,
									review: null,
									dismiss: null,
								},
							};
				},
			);
		});
	}

	for (const [type, reason] of [
		['RATE_LIMITED', 'rate-limit'],
		['FORBIDDEN', 'forbidden'],
	] as const) {
		test(`preserves ${type} during schema discovery`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.getPullRequestReviews(enterpriseTarget), {
						ok: false,
						reason: reason,
					});
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call =>
					call.query.includes('query ReviewOperations')
						? { errors: [{ message: 'Denied', type: type }] }
						: undefined,
			);
		});
	}

	for (const failure of ['HTTP 502', 'network error']) {
		const failDiscovery = () => {
			if (failure === 'network error') throw new TypeError('Network error');
			return Response.json({ message: 'Bad gateway' }, { status: 502 });
		};

		test(`propagates ${failure} during schema discovery on read`, async () => {
			await enterpriseFixture(
				async manager => {
					assert.deepEqual(await manager.getPullRequestReviews(enterpriseTarget), {
						ok: false,
						reason: 'unknown',
					});
				},
				'',
				call => (call.query.includes('query ReviewEntities') ? failDiscovery() : undefined),
			);
		});

		test(`rejects writes before dispatch on ${failure} during schema discovery`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					for (const input of [enterpriseSubmit, resolveThread]) {
						assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'unknown' });
					}
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call => (call.query.includes('query ReviewOperations') ? failDiscovery() : undefined),
			);
		});

		test(`keeps only the receipt on ${failure} during read-back discovery`, async () => {
			let dispatched = false;
			await enterpriseFixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview({ ...enterpriseSubmit, event: 'approve' });
					assert.ok(result.ok && result.status === 'submitted');
					assert.equal(result.reviewId, review.id);
					assert.equal(result.snapshot, undefined);
					assert.equal(mutations(calls).length, 1);
				},
				'',
				call => {
					if (call.mutation) {
						dispatched = true;
						return submitted(0, 'APPROVED');
					}
					if (dispatched && call.query.includes('query ReviewObjects')) return failDiscovery();
					return call.query.includes('items: reviewThreads') ? items(pr.id, []) : undefined;
				},
			);
		});
	}

	test('keeps submissions available when only thread input discovery fails', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				const read = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(read.ok && read.supportedActions);
				assert.equal(read.supportedActions.comment, true);
				assert.equal(read.supportedActions.resolve, false);
				assert.equal(read.supportedActions.reply, false);
				assert.deepEqual(await manager.writePullRequestReview(resolveThread), unsupported);
				assert.equal(mutations(calls).length, 0);
			},
			'',
			call =>
				call.query.includes('query ReviewObjects')
					? { errors: [{ message: 'Introspection disabled' }] }
					: undefined,
		);
	});

	test('propagates authentication failure during introspection', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(enterpriseSubmit), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(mutations(calls).length, 0);
			},
			'',
			call =>
				call.query.includes('query ReviewEntities')
					? Response.json({ message: 'Bad credentials' }, { status: 401 })
					: undefined,
		);
	});

	test('rechecks temporarily unavailable REST controls on the next read', async () => {
		let offline = true;
		await enterpriseFixture(
			async manager => {
				const first = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(first.ok && first.supportedActions);
				assert.equal(first.supportedActions.reply, false);
				assert.equal(first.supportedActions.inline, false);
				assert.equal(first.supportedActions.comment, true);
				offline = false;
				const second = await manager.getPullRequestReviews(enterpriseTarget);
				assert.ok(second.ok && second.supportedActions?.reply && second.supportedActions.inline);
			},
			'',
			call =>
				offline && call.path.startsWith('/api/v3/')
					? Response.json({ message: 'Busy' }, { status: 429 })
					: undefined,
		);
	});

	test('retains the required error following a failed optional resolver', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(resolveThread), {
					ok: false,
					reason: 'not-found',
				});
				assert.equal(mutations(calls).length, 0);
			},
			'',
			call =>
				call.query.includes('query ReviewTarget')
					? {
							errors: [
								{ message: 'Unavailable', path: ['node', 'viewerDidAuthor'] },
								{ message: 'Gone', type: 'NOT_FOUND', path: ['entity'] },
							],
						}
					: undefined,
		);
	});

	const rootPath = '/api/v3/repositories/10/pulls/comments/4904610438';
	for (const path of ['/api/v3/repositories/10', rootPath]) {
		test(`rejects a node mismatch at ${path}`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(enterpriseReply), unsupported);
					assert.ok(calls.some(c => c.path === path));
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call => (call.path === path ? { node_id: 'wrong' } : undefined),
			);
		});
	}

	for (const [status, message, reason] of [
		[404, 'Missing', 'unsupported'],
		[403, 'Rate limit exceeded', 'rate-limit'],
		[429, 'Busy', 'rate-limit'],
		[403, 'Denied', 'forbidden'],
		[500, 'Unavailable', 'unknown'],
		[0, 'Network error', 'unknown'],
	] as const) {
		test(`classifies a failed reply preflight: ${message}`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(enterpriseReply), {
						ok: false,
						reason: reason,
					});
					assert.equal(mutations(calls).length, 0);
				},
				'',
				call => {
					if (call.path !== (status === 429 ? '/api/v3/repositories/10' : rootPath)) return undefined;
					if (!status) throw new TypeError(message);
					return Response.json({ message: message }, { status: status });
				},
			);
		});
	}

	for (const [status, reason] of [
		[404, 'not-found'],
		[410, 'not-found'],
		[405, 'unsupported'],
		[501, 'unsupported'],
	] as const) {
		test(`classifies ${status} after both reply preflights without replay`, async () => {
			await enterpriseFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(enterpriseReply), {
						ok: false,
						reason: reason,
					});
					assert.deepEqual(
						calls.filter(call => !call.query).map(call => call.path),
						[
							'/api/v3/repositories/10',
							rootPath,
							'/api/v3/repositories/10/pulls/5/comments/4904610438/replies',
						],
					);
					assert.equal(mutations(calls).length, 1);
				},
				'',
				call => (call.mutation ? Response.json({ message: 'Rejected' }, { status: status }) : undefined),
			);
		});
	}

	test('checks and replies to a databaseId root across a base branch change', async () => {
		let reads = 0;
		await enterpriseFixture(
			async (manager, calls) => {
				const result = await manager.writePullRequestReview(enterpriseReply);
				assert.ok(result.ok && result.status === 'replied');
				assert.equal(reads, 2);
				assert.ok(calls.some(c => c.path === '/api/v3/repositories/10/pulls/comments/77'));
				assert.equal(mutations(calls)[0].path, '/api/v3/repositories/10/pulls/5/comments/77/replies');
			},
			'',
			call => {
				if (call.query.includes('query ReviewObjects')) {
					return {
						data: {
							repository: { fields: [{ name: 'databaseId' }] },
							comment: { fields: [{ name: 'replyTo' }, { name: 'databaseId' }] },
						},
					};
				}
				if (call.query.startsWith('query ReviewTarget') && call.variables.entityId) {
					assert.match(call.query, /nodes\s*\{\s*id databaseId/);
					const row = entity({
						...thread,
						comments: page([{ ...root, url: enterpriseUrl, fullDatabaseId: undefined, databaseId: 77 }]),
					});
					return targetData({ url: enterpriseUrl, baseRefName: ++reads === 1 ? 'main' : 'other' }, row);
				}
				if (call.path === '/api/v3/repositories/10/pulls/comments/77') return { node_id: root.id };
				if (call.mutation) return { node_id: 'reply', in_reply_to_id: 77, pull_request_review_id: 1 };
				return undefined;
			},
		);
	});

	test('confirms resolution, reopening and dismissal on the installation', async () => {
		let resolved = false;
		let dismissed = false;
		await enterpriseFixture(
			async (manager, calls) => {
				for (const action of [resolveThread, unresolveThread, dismissReview]) {
					const result = await manager.writePullRequestReview(action);
					assert.ok(result.ok && result.snapshot);
					assert.equal(result.snapshot.pullRequest.domain, domain);
					assert.equal(result.snapshot.threads[0].isResolved, action.action === 'resolve');
					assert.equal(
						result.snapshot.reviews[0].state,
						action.action === 'dismiss' ? 'dismissed' : 'approved',
					);
				}
				assert.equal(mutations(calls).length, 3);
			},
			'',
			call => {
				const row = {
					...thread,
					isResolved: resolved,
					viewerCanResolve: !resolved,
					viewerCanUnresolve: resolved,
					comments: page([{ ...root, url: enterpriseUrl }]),
				};
				if (call.query.includes('mutation ChangeReviewThread')) {
					resolved = !call.query.includes('unresolveReviewThread');
					return { data: { change: { thread: { id: thread.id, isResolved: resolved } } } };
				}

				if (call.query.includes('mutation DismissReview')) {
					dismissed = true;
				}
				if (call.query.startsWith('query ReviewTarget') && call.variables.entityId === thread.id) {
					return targetData({ url: enterpriseUrl }, entity(row));
				}
				if (call.query.includes('items: reviewThreads')) return items(pr.id, [row]);
				if (dismissed && call.query.includes('items: reviews')) {
					return items(pr.id, [{ ...review, url: enterpriseUrl, state: 'DISMISSED' }]);
				}
				return undefined;
			},
		);
	});
	test('resolves a thread when the caller also passes the reply receipt comment ID', async () => {
		let resolved = false;
		const input = { ...resolveThread, commentId: root.id };
		await enterpriseFixture(
			async (manager, calls) => {
				const result = await manager.writePullRequestReview(input);
				assert.ok(result.ok && result.status === 'resolved', JSON.stringify(result));
				assert.equal(result.snapshot?.threads[0].isResolved, true);
				assert.equal(mutations(calls).length, 1);
			},
			'',
			call => {
				const row = {
					...thread,
					isResolved: resolved,
					viewerCanResolve: !resolved,
					viewerCanUnresolve: resolved,
					comments: page([{ ...root, url: enterpriseUrl }]),
				};
				if (call.query.includes('mutation ChangeReviewThread')) {
					resolved = true;
					return { data: { change: { thread: { id: thread.id, isResolved: true } } } };
				}
				if (call.query.startsWith('query ReviewTarget')) return targetData({ url: enterpriseUrl }, entity(row));
				if (call.query.includes('items: reviewThreads')) return items(pr.id, [row]);
				return undefined;
			},
		);
	});
	test('never follows a redirect or replays an uncertain mutation', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview(enterpriseSubmit), {
					ok: false,
					reason: 'outcome-unknown',
				});
				assert.equal(mutations(calls).length, 1);
			},
			'',
			call => (call.mutation ? Response.redirect('https://api.github.com/graphql', 307) : undefined),
		);
	});

	test('honors policy refusals without replay', async () => {
		await enterpriseFixture(
			async (manager, calls) => {
				assert.deepEqual(await manager.writePullRequestReview({ ...dismiss, ...installation }), {
					ok: false,
					reason: 'forbidden',
				});
				assert.equal(mutations(calls).length, 1);
			},
			'',
			call => (call.mutation ? { errors: [{ type: 'FORBIDDEN', message: 'Policy denied' }] } : undefined),
		);
	});
});

suite('GitHub.com pull request diffs', () => {
	const input = { ...target, baseSha: base, headSha: head };
	const renamed = {
		filename: inline.path,
		previous_filename: 'old.ts',
		status: 'renamed',
		patch: patch,
		additions: 3,
		deletions: 2,
	};
	const removed = {
		filename: 'gone',
		status: 'removed',
		patch: '@@ -1,2 +0,0 @@\n-first\n-last\n\\ No newline at end of file',
		additions: 0,
		deletions: 2,
	};
	function respond(files: object[], total = files.length) {
		return (call: Request) => {
			if (call.query.includes('ReviewTarget')) return targetData({ changedFiles: total });
			if (call.path.includes('/compare/')) return { ...comparison, files: files };
			if (call.mutation) return submitted(1);
			return undefined;
		};
	}
	test('pages the pinned comparison and accepts ranges selected on either side', async () => {
		await fixture(
			async (manager, calls) => {
				const reviews = await manager.getPullRequestReviews(target);
				assert.ok(reviews.ok);
				assert.equal(reviews.baseSha, base);
				const first = await manager.getPullRequestDiff({ ...input, perPage: 1 });
				assert.ok(first.ok && first.complete);
				assert.equal(first.nextPage, 2);
				assert.equal(first.files[0].previousPath, 'old.ts');
				assert.equal(first.files[0].hunks.length, 2);
				assert.deepEqual(first.files[0].hunks[0].lines[0], {
					kind: 'context',
					left: 1,
					right: 1,
					text: 'context',
				});
				const second = await manager.getPullRequestDiff({ ...input, perPage: 1, page: first.nextPage });
				assert.ok(second.ok && second.complete);
				assert.equal(second.nextPage, undefined);
				const lines = second.files[0].hunks[0].lines;
				assert.equal(lines[2].kind, 'marker');
				for (const comment of [
					{
						...inline,
						path: first.files[0].path,
						startSide: 'RIGHT',
						startLine: first.files[0].hunks[0].lines[2].right,
						line: first.files[0].hunks[0].lines[4].right!,
					},
					{
						...inline,
						path: second.files[0].path,
						startSide: 'LEFT',
						side: 'LEFT',
						startLine: lines[0].left,
						line: lines[1].left!,
					},
				] as const) {
					const result = await manager.writePullRequestReview({
						...submit,
						expectedBaseSha: base,
						comments: [comment],
					});
					assert.ok(result.ok);
				}
				assert.equal(mutations(calls).length, 2);
			},
			respond([renamed, removed]),
		);
	});
	test('keeps missing, cut and silently shortened patches unselectable', async () => {
		await fixture(
			async manager => {
				const result = await manager.getPullRequestDiff(input);
				assert.ok(result.ok && !result.complete);
				assert.deepEqual(
					result.files.map(file => file.unavailable),
					['missing-patch', 'invalid-patch', 'invalid-patch'],
				);
				assert.ok(result.files.every(file => !file.hunks.length));
			},
			respond([
				{ ...renamed, filename: 'binary', patch: undefined },
				{ ...renamed, patch: patch.slice(0, -6) },
				{ ...renamed, filename: 'short', additions: 4 },
			]),
		);
	});
	test('reports the compare ceiling independently of the page boundary', async () => {
		for (const total of [300, 301]) {
			await fixture(
				async manager => {
					const result = await manager.getPullRequestDiff({ ...input, page: 3, perPage: 100 });
					assert.ok(result.ok);
					assert.equal(result.complete, total === 300);
					assert.equal(result.totalFiles, total);
					assert.equal(result.fileLimit, 300);
					assert.equal(result.files.length, 100);
					assert.equal(result.nextPage, undefined);
				},
				respond(
					Array.from({ length: 300 }, (_, i) => ({ ...renamed, filename: String(i) })),
					total,
				),
			);
		}
	});
	test('rejects invalid pagination and a comparison GitHub cannot render', async () => {
		await fixture(
			async manager => {
				for (const options of [
					{ page: 0 },
					{ page: 1.5 },
					{ perPage: 101 },
					{ perPage: 0 },
					{ headSha: 'HEAD' },
				]) {
					assert.deepEqual(await manager.getPullRequestDiff({ ...input, ...options }), {
						ok: false,
						reason: 'invalid-input',
					});
				}
				assert.deepEqual(await manager.getPullRequestDiff(input), { ok: false, reason: 'diff-unavailable' });
			},
			call =>
				call.path.includes('/compare/')
					? Response.json({ message: 'Too large' }, { status: 422 })
					: respond([renamed])(call),
		);
	});
	test('rejects either ref moving during the comparison and a stale approved base before submit', async () => {
		for (const changed of [
			{ baseRefOid: head },
			{ headRefOid: base },
			{ baseRef: { target: { oid: head } } },
			{ headRef: { target: { oid: base } } },
		]) {
			let compared = false;
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.getPullRequestDiff(input), { ok: false, reason: 'stale-diff' });
					if ('baseRefOid' in changed) {
						assert.deepEqual(
							await manager.writePullRequestReview({
								...submit,
								expectedBaseSha: base,
								comments: [inline],
							}),
							{ ok: false, reason: 'base-changed' },
						);
					}
					assert.equal(mutations(calls).length, 0);
				},
				call => {
					if (call.path.includes('/compare/')) {
						compared = true;
					}
					if (compared && call.query.includes('ReviewTarget')) {
						return targetData({ ...changed, changedFiles: 1 });
					}
					return respond([renamed])(call);
				},
			);
		}
	});
});

const writtenReview = { ...review, state: 'COMMENTED', viewerCanUpdate: true };
const writtenRoot = { ...root, viewerCanUpdate: true, viewerCanDelete: true };
const writtenReply = { ...writtenRoot, id: 'Reply', body: 'Answer', replyTo: { id: root.id } };
const writtenAnchor = {
	path: thread.path,
	line: 4,
	side: 'RIGHT',
	startLine: null,
	startSide: null,
	originalLine: 4,
	originalStartLine: null,
	isOutdated: false,
} as const;
const editReview = {
	...target,
	action: 'edit-review',
	reviewId: review.id,
	expectedBody: review.body,
	body: 'Corrected summary',
} as const;
const deleteComment = {
	...target,
	action: 'delete-comment',
	commentId: writtenReply.id,
	threadId: thread.id,
	expectedAnchor: writtenAnchor,
	expectedReplyToId: root.id,
	expectedBody: writtenReply.body,
} as const;
const editComment = { ...deleteComment, action: 'edit-comment', body: 'Corrected answer' } as const;
const deleteRoot = { ...deleteComment, commentId: root.id, expectedReplyToId: null, expectedBody: root.body } as const;
const changed = (row: { id: string; body: string; state: string }, body = row.body) => ({
	id: row.id,
	state: row.state,
	body: body,
	pullRequest: { id: pr.id },
});
const editedReview = {
	data: { updatePullRequestReview: { pullRequestReview: changed(writtenReview, editReview.body) } },
};
const editedComment = {
	data: { updatePullRequestReviewComment: { pullRequestReviewComment: changed(writtenReply, editComment.body) } },
};
const deletedComment = (row: Parameters<typeof changed>[0] = writtenReply) => ({
	data: { deletePullRequestReviewComment: { pullRequestReviewComment: changed(row) } },
});

type PublishedComment = { id: string } & Record<string, unknown>;
type Published = {
	review?: object;
	comments?: readonly PublishedComment[];
	selected?: PublishedComment;
	thread?: object;
	threadPrId?: string;
	otherThreads?: readonly object[];
	changes?: object;
	prId?: string;
	writable?: boolean;
};
function publishedRead(
	call: Request,
	{ review: row = writtenReview, comments = [writtenRoot, writtenReply], prId = pr.id, ...state }: Published = {},
) {
	const current = { ...thread, ...state.thread, comments: page([...comments]) };
	if (call.query.includes('items: reviews(')) return items(pr.id, [row]);
	if (call.query.includes('items: reviewThreads(')) {
		return items(pr.id, [...(comments.length ? [current] : []), ...(state.otherThreads ?? [])]);
	}
	if (!call.query.includes('ReviewTarget')) return undefined;

	const comment = [state.selected, ...comments].find(c => c?.id === call.variables.commentId);
	const { data } = targetData(
		state.changes,
		call.variables.entityId === review.id
			? { ...row, __typename: 'PullRequestReview', pullRequest: { id: prId } }
			: { ...current, __typename: 'PullRequestReviewThread', pullRequest: { id: state.threadPrId ?? pr.id } },
	);
	return {
		data: {
			...data,
			repository: { ...data.repository, isArchived: state.writable === false },
			comment: comment ? { ...comment, __typename: 'PullRequestReviewComment', pullRequest: { id: prId } } : null,
		},
	};
}
function publishedFixture(
	run: Parameters<typeof fixture>[0],
	response: object | (() => Response | object),
	before?: Published,
	after: Published = before ?? {},
) {
	let sent = false;
	return fixture(run, call => {
		if (!call.mutation) return publishedRead(call, sent ? after : before);

		sent = true;
		return response instanceof Function ? response() : response;
	});
}

suite('IntegrationManager GitHub published review edits', () => {
	test('reports advisory edit and delete permissions per review and comment on GitHub.com only', async () => {
		await fixture(
			async manager => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.deepEqual(
					result.reviews.map(r => [r.id, r.viewerCanUpdate]),
					[
						[review.id, true],
						['Empty', false],
						['Foreign', false],
					],
				);
				assert.deepEqual(
					result.threads[0].comments.map(c => [c.id, c.replyToId, c.viewerCanUpdate, c.viewerCanDelete]),
					[
						[root.id, null, true, false],
						[writtenReply.id, root.id, false, true],
					],
				);
			},
			call => {
				if (call.query.includes('items: reviews(')) {
					return items(pr.id, [
						writtenReview,
						{ ...writtenReview, id: 'Empty', body: '' },
						{ ...writtenReview, id: 'Foreign', viewerCanUpdate: false },
					]);
				}

				return publishedRead(call, {
					comments: [
						{ ...writtenRoot, viewerCanDelete: false },
						{ ...writtenReply, viewerCanUpdate: false },
					],
				});
			},
		);
		await fixture(
			async manager => {
				const result = await manager.getPullRequestReviews(target);
				assert.ok(result.ok);
				assert.equal(result.reviews[0].viewerCanUpdate, false);
				assert.deepEqual(
					result.threads[0].comments.map(c => [c.viewerCanUpdate, c.viewerCanDelete]),
					[
						[false, false],
						[false, false],
					],
				);
			},
			call => publishedRead(call, { writable: false }),
		);
		await enterpriseFixture(async (manager, calls) => {
			const result = await manager.getPullRequestReviews(enterpriseTarget);
			assert.ok(result.ok);
			assert.equal('viewerCanUpdate' in result.reviews[0], false);
			assert.equal('viewerCanDelete' in result.threads[0].comments[0], false);
			assert.ok(calls.every(call => !/viewerCan(Update|Delete)/.test(call.query)));
		});
	});

	test('sends one mutation by node ID and confirms the change with a separate read', async () => {
		const cases = [
			{
				input: editReview,
				mutation: 'updatePullRequestReview',
				variables: { pullRequestReviewId: review.id, body: editReview.body },
				response: editedReview,
				after: { review: { ...writtenReview, body: editReview.body } },
				receipt: { status: 'review-edited', reviewId: review.id },
			},
			{
				input: editComment,
				mutation: 'updatePullRequestReviewComment',
				variables: { pullRequestReviewCommentId: writtenReply.id, body: editComment.body },
				response: editedComment,
				after: { comments: [writtenRoot, { ...writtenReply, body: editComment.body }] },
				receipt: { status: 'comment-edited', threadId: thread.id, commentId: writtenReply.id },
			},
			{
				input: deleteComment,
				mutation: 'deletePullRequestReviewComment',
				variables: { id: writtenReply.id },
				response: deletedComment(),
				after: { comments: [writtenRoot] },
				receipt: { status: 'comment-deleted', threadId: thread.id, commentId: writtenReply.id },
			},
		];
		for (const scenario of cases) {
			await publishedFixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview(scenario.input);
					assert.ok(result.ok, JSON.stringify(result));
					const { snapshot, ok, ...receipt } = result;
					assert.deepEqual(receipt, scenario.receipt);
					assert.ok(snapshot);
					assert.equal(mutations(calls).length, 1);
					const [call] = mutations(calls);
					assert.ok(call.query.includes(`${scenario.mutation}(`));
					assert.deepEqual(call.variables.input, scenario.variables);
					assert.equal(call.path, '/graphql');
					const sent = calls.indexOf(call);
					assert.ok(calls[sent - 1].query.includes('ReviewTarget'));
					assert.ok(calls.slice(sent + 1).some(c => c.query.includes('items: reviewThreads(')));
				},
				scenario.response,
				undefined,
				scenario.after,
			);
		}
	});

	test('deletes a root comment and reports the surviving replies or the removed thread', async () => {
		const promoted = { ...writtenReply, replyTo: null };
		await publishedFixture(
			async manager => {
				const result = await manager.writePullRequestReview(deleteRoot);
				assert.ok(result.ok && result.status === 'comment-deleted', JSON.stringify(result));
				assert.deepEqual(
					result.snapshot?.threads.map(t => [t.id, t.comments.map(c => [c.id, c.replyToId])]),
					[[thread.id, [[writtenReply.id, null]]]],
				);
			},
			deletedComment(writtenRoot),
			undefined,
			{ comments: [promoted] },
		);
		await publishedFixture(
			async manager => {
				const result = await manager.writePullRequestReview(deleteRoot);
				assert.ok(result.ok && result.status === 'comment-deleted', JSON.stringify(result));
				assert.deepEqual(result.snapshot?.threads, []);
			},
			deletedComment(writtenRoot),
			{ comments: [writtenRoot] },
			{ comments: [] },
		);
	});

	test('edits and deletes on a closed pull request, leaving a private draft untouched', async () => {
		const draftOnly = { ...draftThread, id: 'DraftThread' };
		const beside = { changes: { state: 'CLOSED', pending: pending }, otherThreads: [draftOnly] };
		const untouched = { ...draft, comments: [{ ...draft.comments[0], threadId: draftOnly.id }] };
		for (const [input, response, after, replies] of [
			[editReview, editedReview, { review: { ...writtenReview, body: editReview.body } }, [writtenReply.body]],
			[
				editComment,
				editedComment,
				{ comments: [writtenRoot, { ...writtenReply, body: editComment.body }] },
				[editComment.body],
			],
			[deleteComment, deletedComment(), { comments: [writtenRoot] }, []],
		] as const) {
			await publishedFixture(
				async (manager, calls) => {
					const result = await manager.writePullRequestReview(input);
					assert.ok(result.ok, JSON.stringify(result));
					assert.equal(mutations(calls).length, 1);
					assert.equal(result.snapshot?.pullRequest.state, 'closed');
					assert.equal(result.snapshot.reviews[0].body, input === editReview ? editReview.body : review.body);
					assert.deepEqual(
						result.snapshot.threads.map(t => [t.id, t.comments.slice(1).map(c => c.body)]),
						[[thread.id, replies]],
					);
					assert.deepEqual(result.snapshot.pendingReview, untouched);
				},
				response,
				beside,
				{ ...beside, ...after },
			);
		}
	});

	test('refuses a review, thread or comment outside the canonical pull request', async () => {
		const otherRoot = { ...writtenRoot, id: 'OtherRoot', body: root.body };
		const elsewhere = { ...writtenReply, id: 'Elsewhere', replyTo: { id: otherRoot.id } };
		for (const [input, state, reason] of [
			[editReview, { prId: 'PR_other' }, 'not-found'],
			[editComment, { prId: 'PR_other' }, 'not-found'],
			[deleteComment, { prId: 'PR_other' }, 'not-found'],
			[{ ...editReview, reviewId: thread.id }, {}, 'not-found'],
			[{ ...editComment, commentId: 'Missing' }, {}, 'not-found'],
			[
				{ ...deleteComment, commentId: elsewhere.id, expectedReplyToId: otherRoot.id },
				{ selected: elsewhere },
				'target-changed',
			],
			[
				{ ...editComment, commentId: elsewhere.id, expectedReplyToId: otherRoot.id },
				{ selected: elsewhere },
				'target-changed',
			],
			[{ ...deleteRoot, commentId: otherRoot.id }, { selected: otherRoot }, 'target-changed'],
			[deleteComment, { threadPrId: 'PR_other' }, 'not-found'],
			[editComment, { threadPrId: 'PR_other' }, 'not-found'],
			[editReview, { writable: false }, 'blocked'],
			[deleteComment, { writable: false }, 'blocked'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
				call => {
					if (call.variables.entityId === thread.id && input.action === 'edit-review') {
						return targetData({}, entity(thread));
					}

					return publishedRead(call, state);
				},
			);
		}
	});

	test('never treats a pending review or draft comment as published', async () => {
		for (const [input, state] of [
			[editReview, { review: { ...writtenReview, state: 'PENDING', submittedAt: null } }],
			[editComment, { comments: [writtenRoot, { ...writtenReply, state: 'PENDING', publishedAt: null }] }],
			[deleteComment, { comments: [writtenRoot, { ...writtenReply, state: 'PENDING', publishedAt: null }] }],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'blocked' });
					assert.equal(mutations(calls).length, 0);
				},
				call => publishedRead(call, state),
			);
		}
	});

	test('sends nothing when the target was edited, moved or deleted after the approved read', async () => {
		for (const [input, state, reason] of [
			[editReview, { review: { ...writtenReview, body: 'Edited elsewhere' } }, 'target-changed'],
			[editComment, { comments: [writtenRoot, { ...writtenReply, body: 'Edited elsewhere' }] }, 'target-changed'],
			[
				deleteComment,
				{ comments: [writtenRoot, { ...writtenReply, body: 'Edited elsewhere' }] },
				'target-changed',
			],
			[deleteComment, { comments: [{ ...writtenReply, replyTo: null }] }, 'target-changed'],
			[editComment, { thread: { isOutdated: true, line: null } }, 'target-changed'],
			[editComment, { thread: { subjectType: 'FILE' } }, 'target-changed'],
			[
				{ ...deleteComment, expectedAnchor: { ...writtenAnchor, subjectType: 'FILE' } },
				{ thread: { subjectType: 'LINE' } },
				'target-changed',
			],
			[deleteComment, { thread: { path: 'src/renamed.ts' } }, 'target-changed'],
			[editComment, { comments: [writtenRoot] }, 'not-found'],
			[deleteComment, { comments: [] }, 'not-found'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 0);
				},
				call => publishedRead(call, state),
			);
		}
	});

	test('returns a typed refusal for missing permission before and at dispatch', async () => {
		const readOnly = { ...writtenReply, viewerCanUpdate: false, viewerCanDelete: false };
		for (const [input, state] of [
			[editReview, { review: { ...writtenReview, viewerCanUpdate: false } }],
			[editComment, { comments: [writtenRoot, readOnly] }],
			[deleteComment, { comments: [writtenRoot, readOnly] }],
			[deleteComment, { comments: [writtenRoot, { ...writtenReply, viewerCanDelete: undefined }] }],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: 'forbidden' });
					assert.equal(mutations(calls).length, 0);
				},
				call => publishedRead(call, state),
			);
		}

		for (const [input, error, reason] of [
			[editReview, { type: 'FORBIDDEN', message: 'Resource not accessible by integration' }, 'forbidden'],
			[editComment, { type: 'FORBIDDEN', message: 'Resource not accessible by integration' }, 'forbidden'],
			[deleteComment, { type: 'FORBIDDEN', message: 'Resource not accessible by integration' }, 'forbidden'],
			[deleteComment, { type: 'NOT_FOUND', message: 'Could not resolve to a node' }, 'not-found'],
			[editComment, { type: 'UNPROCESSABLE', message: "Body can't be blank" }, 'invalid-input'],
			[
				editReview,
				{ type: 'VALIDATION', message: 'Could not edit a review with a missing body.' },
				'target-changed',
			],
			[editComment, { type: 'RATE_LIMITED', message: 'Limit' }, 'rate-limit'],
		] as const) {
			await publishedFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), { ok: false, reason: reason });
					assert.equal(mutations(calls).length, 1);
				},
				{ data: null, errors: [error] },
			);
		}
	});

	test('rejects unsupported summaries, unchanged text, incomplete targets and other installations', async () => {
		const elsewhere = { providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise, domain: domain };
		for (const [input, state, reason] of [
			[{ ...editReview, expectedBody: '' }, { review: { ...writtenReview, body: '' } }, 'unsupported'],
			[{ ...editReview, body: '  ' }, {}, 'unsupported'],
			[{ ...editReview, body: '' }, {}, 'unsupported'],
			[{ ...editReview, body: editReview.expectedBody }, {}, 'invalid-input'],
			[{ ...editReview, reviewId: '' }, {}, 'invalid-input'],
			[{ ...editComment, body: editComment.expectedBody }, {}, 'invalid-input'],
			[{ ...editComment, body: ' ' }, {}, 'invalid-input'],
			[{ ...editComment, expectedBody: '' }, {}, 'invalid-input'],
			[{ ...deleteComment, threadId: '' }, {}, 'invalid-input'],
			[{ ...deleteComment, expectedReplyToId: '' }, {}, 'invalid-input'],
			[{ ...deleteComment, expectedAnchor: undefined as never }, {}, 'invalid-input'],
			[{ ...editReview, ...elsewhere }, {}, 'unsupported'],
			[{ ...editComment, ...elsewhere }, {}, 'unsupported'],
			[{ ...deleteComment, ...elsewhere }, {}, 'unsupported'],
		] as const) {
			await fixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input as PullRequestReviewWriteOptions), {
						ok: false,
						reason: reason,
					});
					assert.equal(mutations(calls).length, 0);
				},
				call => publishedRead(call, state),
			);
		}
	});

	test('pins the approved text and anchor before awaiting connection selection', async () => {
		const input: Extract<PullRequestReviewWriteOptions, { action: 'edit-comment' }> = {
			...editComment,
			expectedAnchor: { ...writtenAnchor },
		};
		await publishedFixture(
			async (manager, calls) => {
				const pendingResult = manager.writePullRequestReview(input);
				input.body = 'Swapped';
				input.commentId = 'Other';
				input.expectedAnchor.path = 'other.ts';
				const result = await pendingResult;
				assert.ok(result.ok, JSON.stringify(result));
				assert.deepEqual(mutations(calls)[0].variables.input, {
					pullRequestReviewCommentId: writtenReply.id,
					body: editComment.body,
				});
			},
			editedComment,
			undefined,
			{ comments: [writtenRoot, { ...writtenReply, body: editComment.body }] },
		);
	});

	test('never replays a lost response or a mismatched receipt, even when the change is visible', async () => {
		const other = { ...writtenReply, id: 'Other' };
		for (const [input, response, after] of [
			[editReview, undefined, { review: { ...writtenReview, body: editReview.body } }],
			[editComment, undefined, { comments: [writtenRoot, { ...writtenReply, body: editComment.body }] }],
			[deleteComment, undefined, { comments: [writtenRoot] }],
			[editReview, Response.json({ message: 'Lost' }, { status: 503 }), {}],
			[editReview, { data: { updatePullRequestReview: null } }, {}],
			[
				editReview,
				{ data: { updatePullRequestReview: { pullRequestReview: changed(writtenReview, 'Other text') } } },
				{},
			],
			[
				editReview,
				{
					data: {
						updatePullRequestReview: {
							pullRequestReview: { ...changed(writtenReview, editReview.body), state: 'PENDING' },
						},
					},
				},
				{},
			],
			[
				editComment,
				{
					data: {
						updatePullRequestReviewComment: {
							pullRequestReviewComment: { ...changed(writtenReply, editComment.body), state: 'PENDING' },
						},
					},
				},
				{},
			],
			[
				editComment,
				{ data: { updatePullRequestReviewComment: { pullRequestReviewComment: changed(other) } } },
				{},
			],
			[deleteComment, deletedComment(other), {}],
			[
				deleteComment,
				{
					data: {
						deletePullRequestReviewComment: {
							pullRequestReviewComment: { ...changed(writtenReply), pullRequest: { id: 'PR_other' } },
						},
					},
				},
				{},
			],
		] as const) {
			await publishedFixture(
				async (manager, calls) => {
					assert.deepEqual(await manager.writePullRequestReview(input), {
						ok: false,
						reason: 'outcome-unknown',
					});
					assert.equal(mutations(calls).length, 1);
				},
				() => {
					if (!response) throw new Error('connection lost');

					return response;
				},
				undefined,
				after,
			);
		}
	});

	test('withholds the snapshot until a separate read shows the change', async () => {
		for (const [input, response] of [
			[editReview, editedReview],
			[editComment, editedComment],
			[deleteComment, deletedComment()],
		] as const) {
			await publishedFixture(async (manager, calls) => {
				const result = await manager.writePullRequestReview(input);
				assert.ok(result.ok, JSON.stringify(result));
				assert.equal(result.snapshot, undefined);
				assert.equal(mutations(calls).length, 1);
			}, response);
		}
	});

	test('stops before dispatch when the session changes and suppresses a stale snapshot afterwards', async () => {
		let change: () => Promise<boolean>;
		await fixture(
			async (manager, calls, replace) => {
				change = replace;
				assert.deepEqual(await manager.writePullRequestReview(deleteComment), {
					ok: false,
					reason: 'no-connection',
				});
				assert.equal(mutations(calls).length, 0);
			},
			async call => {
				if (call.query.includes('ReviewTarget')) {
					await change();
				}

				return publishedRead(call);
			},
		);
		await fixture(
			async (manager, calls, replace) => {
				change = replace;
				const result = await manager.writePullRequestReview(deleteComment);
				assert.ok(result.ok && result.status === 'comment-deleted', JSON.stringify(result));
				assert.equal(result.credentialChanged, true);
				assert.equal(result.snapshot, undefined);
				assert.equal(mutations(calls).length, 1);
			},
			async call => {
				if (!call.mutation) return publishedRead(call);

				await change();
				return deletedComment();
			},
		);
	});
});
