import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueTransferPrepareOptions, IssueTransferWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Corp', repo: 'planning', number: 7 };
const destination = { owner: 'Corp', repo: 'archive' };
const target = { ...selected, issue: issue, destination: destination };
const url = 'https://github.com/Corp/planning/issues/7';
const movedUrl = 'https://github.com/Corp/archive/issues/42';
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };
const createdAt = '2026-12-29T18:24:52Z';
const receipt = {
	owner: 'Corp',
	repo: 'archive',
	number: 42,
	nodeId: 'I42',
	url: movedUrl,
	title: 'Issue',
	state: 'open',
};
const sourceApi = 'https://api.github.com/repos/Corp/planning/issues/7';
const movedApi = 'https://api.github.com/repos/Corp/archive/issues/42';

async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = (id: string, token: string) =>
		configured.storeSession(selected.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	await store('primary', 'other');
	await store('selected', 'chosen');
	const manager = createIntegrationManager(runtime);
	const state = {
		viewer: { id: 'U1', login: 'Viewer' },
		repoId: 'R1',
		destinationId: 'R2',
		issueId: 'I7',
		title: 'Issue',
		permission: 'WRITE',
		destinationPermission: 'WRITE',
		destinationVisibility: 'PRIVATE',
		destinationIssues: true,
		destinationOwner: 'O1',
		scopes: 'repo',
		recent: [] as { id: string; number: number; title: string; createdAt: string; from?: string }[],
		moved: null as { id: string; number: number } | null,
		rest: new Map<string, { status: number; body?: unknown; location?: string; redirect: 'manual' | 'error' }>(),
		missing: false,
		pr: false,
		calls: 0,
		failMutation: false,
		orphan: false,
		answerMutation: true,
	};
	const writes: unknown[] = [];
	const repository = (id: string, name: string, extra: object) => ({
		id: id,
		name: name,
		url: `https://github.com/Corp/${name}`,
		nameWithOwner: `Corp/${name}`,
		visibility: 'PRIVATE',
		isArchived: false,
		isLocked: false,
		hasIssuesEnabled: true,
		viewerPermission: state.permission,
		owner: { id: 'O1', login: 'Corp' },
		...extra,
	});
	const transferredFrom = (from: string | undefined) => ({
		nodes: from === undefined ? [] : [{ __typename: 'TransferredEvent', fromRepository: { id: from } }],
	});
	const movedNode = () =>
		state.moved && {
			__typename: 'Issue',
			id: state.moved.id,
			number: state.moved.number,
			title: state.title,
			state: 'OPEN',
			url: `https://github.com/Corp/archive/issues/${state.moved.number}`,
			createdAt: createdAt,
			repository: { id: state.destinationId, name: 'archive', owner: { login: 'Corp' } },
			timelineItems: transferredFrom(state.repoId),
		};
	const fetch = async (endpoint: unknown, init: RequestInit | undefined, mutation: boolean) => {
		state.calls++;
		const rest = state.rest.get(String(endpoint));
		if (rest != null) {
			assert.equal(init?.method, 'GET');
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer chosen');
			assert.equal(init?.redirect, rest.redirect);
			return Response.json(rest.body ?? null, {
				status: rest.status,
				headers: rest.location === undefined ? {} : { location: rest.location },
			});
		}

		assert.equal(String(endpoint), 'https://api.github.com/graphql');
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: Record<string, unknown>;
		};
		const login = query.startsWith('query WriteViewer');
		assert.equal(new Headers(init.headers).get('authorization'), login ? 'token chosen' : 'Bearer chosen');
		assert.equal(mutation, query.startsWith('mutation'));
		if (login) return Response.json({ data: { viewer: { login: 'viewer' } } });

		if (query.startsWith('mutation')) {
			assert.equal(init.redirect, 'error');
			assert.match(query, /updated: transferIssue\(/);
			writes.push(variables.input);
			if (state.failMutation) {
				if (state.orphan) {
					state.recent.push({ id: 'I42', number: 42, title: state.title, createdAt: createdAt });
				}

				throw new Error('chosen private message');
			}

			state.moved = { id: 'I42', number: 42 };
			if (!state.answerMutation) return Response.json({ data: { updated: { issue: null } } });
			return Response.json({ data: { updated: { issue: movedNode() } } });
		}

		if (query.startsWith('query VerifyIssueTransfer')) {
			assert.equal(variables.id, state.moved?.id);
			return Response.json({ data: { viewer: { id: state.viewer.id }, node: movedNode() } });
		}

		assert.match(query, /^query GetIssueTransfer/);
		const found = {
			__typename: state.pr ? 'PullRequest' : 'Issue',
			id: state.issueId,
			number: 7,
			title: state.title,
			state: 'OPEN',
			url: state.pr ? 'https://github.com/Corp/planning/pull/7' : url,
			createdAt: createdAt,
			repository: { id: state.repoId, name: issue.repo, owner: { login: issue.owner } },
		};
		assert.match(String(variables.since), /^\d{4}-\d{2}-\d{2}T/);
		const recent = state.recent.map(({ from, ...node }) => ({
			__typename: 'Issue',
			state: 'OPEN',
			url: `https://github.com/Corp/archive/issues/${node.number}`,
			repository: { id: state.destinationId, name: 'archive', owner: { login: 'Corp' } },
			timelineItems: transferredFrom(from),
			...node,
		}));
		if (state.moved) {
			recent.unshift(movedNode()!);
		}

		return Response.json(
			{
				data: {
					viewer: state.viewer,
					repository: { ...repository(state.repoId, issue.repo, {}), issue: state.missing ? null : found },
					destination: {
						...repository(state.destinationId, 'archive', {
							viewerPermission: state.destinationPermission,
							visibility: state.destinationVisibility,
							hasIssuesEnabled: state.destinationIssues,
							owner: { id: state.destinationOwner, login: 'Corp' },
						}),
						issues: { nodes: recent, pageInfo: { hasNextPage: false, endCursor: null } },
					},
				},
				...(state.missing && {
					errors: [{ type: 'NOT_FOUND', path: ['repository', 'issue'], message: 'Could not resolve' }],
				}),
			},
			{ headers: { 'x-oauth-scopes': state.scopes } },
		);
	};
	runtime.http.fetch = (endpoint, init) => fetch(endpoint, init, false);
	runtime.http.fetchMutation = (endpoint, init, intent) => {
		assert.equal(intent, 'mutation');
		return fetch(endpoint, init, true);
	};
	function settle(redirected: boolean) {
		const here = { node_id: 'I7', number: 7, title: state.title, state: 'open', html_url: url };
		const there = { node_id: 'I42', number: 42, title: state.title, state: 'open', html_url: movedUrl };
		state.rest.set(
			sourceApi,
			redirected
				? { status: 301, location: movedApi, redirect: 'manual' }
				: { status: 200, body: here, redirect: 'manual' },
		);
		state.rest.set(movedApi, { status: 200, body: there, redirect: 'error' });
	}
	async function prepare(input: IssueTransferPrepareOptions = target): Promise<IssueTransferWriteOptions> {
		let proof: string | undefined;
		const result = await manager.prepareIssueTransfer(input, undefined, undefined, value => {
			proof = value;
		});
		assert.ok(result.ok);
		assert.ok(proof);
		assert.deepEqual(result.plan, {
			issue: { ...issue, expectedNodeId: 'I7' },
			issueRepositoryId: 'R1',
			destination: { ...destination, expectedNodeId: 'R2' },
			viewerId: 'U1',
		});
		assert.deepEqual(result.blockers, []);
		assert.deepEqual(result.capabilities, { transfer: 'allowed' });
		assert.equal(result.transferredTo, null);
		assert.ok(!JSON.stringify(result).includes(proof));
		assert.ok(!JSON.stringify(result).includes('selected'));
		return { ...selected, ...result.plan, expectedConnectionProof: proof };
	}
	return {
		manager: manager,
		prepare: prepare,
		settle: settle,
		state: state,
		store: store,
		writes: writes,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue transfers', () => {
	test('transfers once, returns the new canonical issue and refuses a repeat in the same manager', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare();
			const result = await ctx.manager.writeIssueTransfer(plan);
			assert.ok(result.ok);
			assert.deepEqual(result.issue, {
				owner: 'Corp',
				repo: 'archive',
				number: 42,
				nodeId: 'I42',
				url: movedUrl,
				title: 'Issue',
				state: 'open',
			});
			assert.equal(result.previous.url, url);
			assert.equal(result.previous.nodeId, 'I7');
			assert.equal(result.issueRepositoryId, 'R2');
			assert.ok(!JSON.stringify(result).includes(plan.expectedConnectionProof));
			assert.deepEqual(ctx.writes, [{ issueId: 'I7', repositoryId: 'R2', createLabelsIfMissing: false }]);

			const calls = ctx.state.calls;
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'already-transferred',
				url: movedUrl,
			});
			assert.equal(ctx.state.calls, calls + 1);
			ctx.state.missing = true;
			assert.deepEqual(await ctx.manager.prepareIssueTransfer(target), { ok: false, reason: 'not-found' });
			assert.equal(ctx.writes.length, 1);
		} finally {
			ctx.dispose();
		}
	});

	test('refuses a repeat while the destination may hold the issue and confirms it only through the redirect', async () => {
		for (const [redirected, origin] of [
			[true, 'verified'],
			[false, 'suspected'],
		] as const) {
			const ctx = await setup();
			try {
				ctx.state.recent = [{ id: 'I41', number: 41, title: 'Other', createdAt: createdAt }];
				const plan = await ctx.prepare();
				ctx.state.recent.push({ id: 'I42', number: 42, title: 'Issue', createdAt: createdAt, from: 'R1' });
				ctx.settle(redirected);
				const refused = redirected
					? { ok: false, reason: 'conflict', detail: 'already-transferred', url: movedUrl }
					: { ok: false, reason: 'conflict', detail: 'transfer-suspected', url: url, candidate: receipt };
				assert.deepEqual(await ctx.manager.prepareIssueTransfer(target), refused);
				assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), { ...refused, ...notSent });
				const held = await ctx.manager.getIssueTransfer(target);
				assert.ok(held.ok);
				assert.deepEqual(held.transferredTo, { issue: receipt, origin: origin });
				assert.deepEqual(ctx.writes, []);
			} finally {
				ctx.dispose();
			}
		}

		const ambiguous = await setup();
		try {
			ambiguous.state.recent = [{ id: 'I42', number: 42, title: 'Renamed', createdAt: createdAt, from: 'R1' }];
			assert.deepEqual(await ambiguous.manager.prepareIssueTransfer(target), {
				ok: false,
				reason: 'unknown',
				url: url,
			});
			assert.deepEqual(ambiguous.writes, []);
		} finally {
			ambiguous.dispose();
		}
	});

	test('recovers a lost answer only once the source address redirects to the twin and holds the guard', async () => {
		const ctx = await setup();
		try {
			ctx.state.answerMutation = false;
			const plan = await ctx.prepare();
			ctx.settle(true);
			const result = await ctx.manager.writeIssueTransfer(plan);
			assert.ok(result.ok);
			assert.deepEqual(result.issue, receipt);
			assert.equal(ctx.writes.length, 1);
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'already-transferred',
				url: movedUrl,
			});
		} finally {
			ctx.dispose();
		}

		const lookalike = await setup();
		try {
			lookalike.state.failMutation = true;
			const plan = await lookalike.prepare();
			lookalike.settle(false);
			const result = await lookalike.manager.writeIssueTransfer(plan);
			assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed', url: url });
			assert.equal(lookalike.writes.length, 1);
			assert.deepEqual(await lookalike.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'transfer-suspected',
			});
		} finally {
			lookalike.dispose();
		}

		const suspected = await setup();
		try {
			suspected.state.failMutation = true;
			suspected.state.orphan = true;
			const plan = await suspected.prepare();
			suspected.settle(false);
			assert.deepEqual(await suspected.manager.writeIssueTransfer(plan), {
				ok: false,
				reason: 'unknown',
				outcome: 'unconfirmed',
				url: url,
				candidate: receipt,
			});
			assert.equal(suspected.writes.length, 1);
			assert.deepEqual(await suspected.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'transfer-suspected',
				candidate: receipt,
			});
			assert.equal(suspected.writes.length, 1);
		} finally {
			suspected.dispose();
		}
	});

	test('names the held twin only to a request that passes the dispatch checks', async () => {
		const verified = await setup();
		try {
			const plan = await verified.prepare();
			assert.ok((await verified.manager.writeIssueTransfer(plan)).ok);
			const calls = verified.state.calls;
			for (const change of [
				{ expectedConnectionProof: 'stale' },
				{ connectionId: 'primary' },
				{ expectedLogin: 'other' },
			] as const) {
				assert.deepEqual(
					await verified.manager.writeIssueTransfer({ ...plan, ...change }),
					{ ...notSent, reason: 'no-connection' },
					JSON.stringify(change),
				);
			}
			assert.deepEqual(await verified.manager.writeIssueTransfer(plan, () => false), {
				...notSent,
				reason: 'no-connection',
			});
			assert.deepEqual(await verified.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'already-transferred',
				url: movedUrl,
			});
			assert.equal(verified.writes.length, 1);
			assert.ok(verified.state.calls > calls);
		} finally {
			verified.dispose();
		}

		const suspected = await setup();
		try {
			suspected.state.failMutation = true;
			suspected.state.orphan = true;
			const plan = await suspected.prepare();
			suspected.settle(false);
			const lost = await suspected.manager.writeIssueTransfer(plan);
			assert.ok(!lost.ok && lost.outcome === 'unconfirmed');
			assert.deepEqual(
				await suspected.manager.writeIssueTransfer({ ...plan, expectedConnectionProof: 'stale' }),
				{
					...notSent,
					reason: 'no-connection',
				},
			);
			assert.deepEqual(await suspected.manager.writeIssueTransfer(plan, () => false), {
				...notSent,
				reason: 'no-connection',
			});
			assert.deepEqual(await suspected.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'conflict',
				detail: 'transfer-suspected',
				candidate: receipt,
			});
			assert.equal(suspected.writes.length, 1);
		} finally {
			suspected.dispose();
		}
	});

	test('resolves where a transferred issue lives through the redirect GitHub keeps', async () => {
		const ctx = await setup();
		try {
			const api = 'https://api.github.com/repos/Corp/planning/issues/7';
			const body = { node_id: 'I42', number: 42, title: 'Issue', state: 'open', html_url: movedUrl };
			ctx.state.rest.set(api, {
				status: 301,
				location: 'https://api.github.com/repos/Corp/archive/issues/42',
				redirect: 'manual',
			});
			ctx.state.rest.set('https://api.github.com/repos/Corp/archive/issues/42', {
				status: 200,
				body: body,
				redirect: 'error',
			});
			const resolved = await ctx.manager.resolveTransferredIssue({ ...selected, issue: issue });
			assert.deepEqual(resolved, { ok: true, moved: true, issue: receipt, previous: issue });
			assert.ok(!JSON.stringify(resolved).includes('chosen'));

			ctx.state.rest.set(api, {
				status: 301,
				location: 'https://evil.example/repos/Corp/archive/issues/42',
				redirect: 'manual',
			});
			assert.deepEqual(await ctx.manager.resolveTransferredIssue({ ...selected, issue: issue }), {
				ok: false,
				reason: 'unknown',
			});
			ctx.state.rest.set(api, { status: 404, body: { message: 'Not Found' }, redirect: 'manual' });
			assert.deepEqual(await ctx.manager.resolveTransferredIssue({ ...selected, issue: issue }), {
				ok: false,
				reason: 'not-found',
			});
			assert.deepEqual(
				await ctx.manager.resolveTransferredIssue({ ...selected, issue: { ...issue, number: 0 } }),
				{ ok: false, reason: 'invalid-input' },
			);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('rechecks eligibility, roles and scopes at execution', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare();
			ctx.state.destinationIssues = false;
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'forbidden',
				detail: 'ineligible',
				blockers: ['issues-disabled'],
				url: url,
			});
			ctx.state.destinationIssues = true;
			ctx.state.destinationVisibility = 'PUBLIC';
			ctx.state.destinationOwner = 'O2';
			const state = await ctx.manager.getIssueTransfer(target);
			assert.ok(state.ok);
			assert.deepEqual(state.blockers, ['different-owner', 'private-to-public']);
			ctx.state.destinationVisibility = 'PRIVATE';
			ctx.state.destinationOwner = 'O1';
			ctx.state.destinationPermission = 'MODERATE';
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), {
				...notSent,
				reason: 'forbidden',
				detail: 'unverified',
				url: url,
			});
			ctx.state.destinationPermission = 'TRIAGE';
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), { ...notSent, reason: 'forbidden', url: url });
			ctx.state.destinationPermission = 'WRITE';
			ctx.state.scopes = 'public_repo';
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), { ...notSent, reason: 'forbidden', url: url });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('rejects invalid input, missing issues and pull requests without sending a mutation', async () => {
		const ctx = await setup();
		try {
			const invalid = { ok: false, reason: 'invalid-input' };
			assert.deepEqual(await ctx.manager.prepareIssueTransfer({ ...target, expectedLogin: '' }), invalid);
			assert.deepEqual(
				await ctx.manager.getIssueTransfer({ ...target, destination: { owner: 'Corp', repo: '..' } }),
				invalid,
			);
			assert.deepEqual(
				await ctx.manager.getIssueTransfer({ ...target, destination: { owner: '', repo: 'archive' } }),
				invalid,
			);
			assert.deepEqual(
				await ctx.manager.getIssueTransfer({ ...target, issue: { ...issue, number: 0 } }),
				invalid,
			);
			assert.deepEqual(await ctx.manager.getIssueTransfer({ ...target, connectionId: ' ' }), invalid);
			assert.equal(ctx.state.calls, 0);
			ctx.state.missing = true;
			assert.deepEqual(await ctx.manager.prepareIssueTransfer(target), { ok: false, reason: 'not-found' });
			ctx.state.missing = false;
			ctx.state.pr = true;
			assert.equal((await ctx.manager.getIssueTransfer(target)).ok, false);
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('binds provider, credential, session, viewer, repositories and issue before dispatch', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare();
			for (const [change, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ expectedLogin: 'other' }, 'no-connection'],
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ expectedConnectionProof: '' }, 'invalid-input'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ viewerId: 'other' }, 'conflict'],
				[{ issueRepositoryId: 'other' }, 'conflict'],
				[{ issue: { ...plan.issue, expectedNodeId: 'other' } }, 'conflict'],
				[{ destination: { ...plan.destination, expectedNodeId: 'other' } }, 'conflict'],
				[{ destination: { ...plan.destination, repo: 'elsewhere' } }, 'conflict'],
			] as const) {
				const result = await ctx.manager.writeIssueTransfer({ ...plan, ...change });
				assert.equal(result.ok, false);
				assert.equal(result.reason, reason, JSON.stringify(change));
				assert.equal(result.outcome, 'not-sent');
			}
			await ctx.store('selected', 'rotated');
			assert.deepEqual(await ctx.manager.writeIssueTransfer(plan), { ...notSent, reason: 'no-connection' });
			assert.deepEqual(ctx.writes, []);
		} finally {
			ctx.dispose();
		}
	});

	test('copies the input before asynchronous selection and checks the returned account', async () => {
		const ctx = await setup();
		try {
			const plan = await ctx.prepare();
			const pending = ctx.manager.writeIssueTransfer(plan);
			plan.issue.number = 8;
			plan.viewerId = 'retargeted';
			const result = await pending;
			assert.ok(result.ok);
			assert.equal(result.previous.number, 7);
			assert.deepEqual(ctx.writes, [{ issueId: 'I7', repositoryId: 'R2', createLabelsIfMissing: false }]);
			ctx.state.viewer.login = 'different';
			ctx.state.missing = false;
			ctx.state.moved = null;
			assert.deepEqual(await ctx.manager.getIssueTransfer(target), { ok: false, reason: 'no-connection' });
		} finally {
			ctx.dispose();
		}
	});
});
