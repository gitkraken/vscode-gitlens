import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueArtifactWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

const selected = { providerId: GitCloudHostIntegrationId.GitHub, connectionId: 'selected', expectedLogin: 'viewer' };
const issue = { owner: 'Org', repo: 'Planning', number: 7, expectedNodeId: 'I_7' };
const api = 'https://api.github.com';
const artifactsUrl = `${api}/repos/Org/Planning/issues/7/artifacts`;
const subject = {
	__typename: 'Issue',
	id: issue.expectedNodeId,
	number: issue.number,
	title: 'Issue',
	state: 'OPEN',
	url: 'https://github.com/Org/Planning/issues/7',
	repository: { name: issue.repo, owner: { login: issue.owner } },
};
const repository = {
	id: 'R_issue',
	nameWithOwner: 'Org/Planning',
	isArchived: false,
	visibility: 'PRIVATE',
	viewerPermission: 'WRITE',
};
const viewer = { id: 'U_viewer', login: 'Viewer' };
const receipt = {
	owner: issue.owner,
	repo: issue.repo,
	number: issue.number,
	nodeId: issue.expectedNodeId,
	url: subject.url,
	title: subject.title,
	state: 'open',
};
const identities = {
	issueRepositoryId: repository.id,
	repository: { id: repository.id, nameWithOwner: repository.nameWithOwner },
	viewer: viewer,
};
const actor = { login: 'Viewer', id: 41 };
const notSent = { ok: false, outcome: 'not-sent', mutationDispatched: false };
const invalid = { ok: false, reason: 'invalid-input' };

function without(value: object, key: string): Record<string, unknown> {
	return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
}

type Version = {
	version: number;
	name: string;
	body: string;
	body_html: string;
	created_at: string;
	actor: typeof actor;
};
type Stored = {
	id: number;
	number: number;
	type: string;
	name: string;
	body: string;
	updated_at: string;
	versions: Version[];
};

function stored(number: number, type: string, name: string, body: string, versions = 1): Stored {
	return {
		id: 1000 + number,
		number: number,
		type: type,
		name: name,
		body: body,
		updated_at: `2026-01-0${versions}T00:00:00Z`,
		versions: Array.from({ length: versions }, (_, i) => ({
			version: i + 1,
			name: name,
			body: i + 1 === versions ? body : `${body} v${i + 1}`,
			body_html: `<p>${body}</p>`,
			created_at: `2026-01-0${i + 1}T00:00:00Z`,
			actor: actor,
		})),
	};
}

function raw(artifact: Stored) {
	return {
		id: artifact.id,
		number: artifact.number,
		type: artifact.type,
		name: artifact.name,
		body: artifact.body,
		body_html: `<p>${artifact.body}</p>`,
		description: artifact.body,
		creator: actor,
		updated_by_actor: actor,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: artifact.updated_at,
		html_url: `${subject.url}/artifacts/${artifact.number}`,
	};
}

function parse(init: RequestInit | undefined) {
	assert.ok(typeof init?.body === 'string');
	const message = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
	const viewer = message.query.startsWith('query WriteViewer');
	assert.equal(new Headers(init.headers).get('authorization'), viewer ? 'token chosen' : 'Bearer chosen');
	return { ...message, viewer: viewer };
}

async function setup() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const [id, token] of [
		['primary', 'other'],
		['selected', 'chosen'],
	]) {
		await configured.storeSession(selected.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	}

	const manager = createIntegrationManager(runtime);
	const artifacts = new Map<number, Stored>([
		[1, stored(1, 'generic', 'Notes', '# first', 2)],
		[2, stored(2, 'link', 'Design', 'https://example.com/design')],
		[3, stored(3, 'plan', 'Plan', '- [ ] step')],
	]);
	const state: {
		target: object;
		scopes: string;
		moved: string | undefined;
		list: (() => Response) | undefined;
	} = { target: {}, scopes: 'repo', moved: undefined, list: undefined };
	const reads: { query: string; variables: Record<string, unknown> }[] = [];
	const rest: { method: string; url: string; redirect: string | undefined }[] = [];
	const writes: { method: string; url: string; body: unknown }[] = [];
	const calls = { total: 0 };
	const serve = (artifact: Stored, perPage: number, page: number) => {
		const newest = [...artifact.versions].reverse();
		const versions = newest.slice((page - 1) * perPage, page * perPage);
		return Response.json({
			artifact: raw(artifact),
			versions: versions,
			has_next_page: page * perPage < newest.length,
			total_count: newest.length,
		});
	};
	const mutate = (url: string, init: RequestInit | undefined): Response => {
		assert.equal(init?.redirect, 'error');
		const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
		writes.push({ method: init?.method ?? '', url: url, body: body });
		if (init?.method === 'POST') {
			assert.equal(url, artifactsUrl);
			const number = Math.max(0, ...artifacts.keys()) + 1;
			const created = stored(number, String(body?.type), String(body?.name), String(body?.body));
			artifacts.set(number, created);
			return Response.json(raw(created), { status: 201 });
		}

		const number = Number(/\/artifacts\/(\d+)$/.exec(url)?.[1]);
		const artifact = artifacts.get(number);
		assert.ok(artifact);
		if (init?.method === 'PATCH') {
			if (typeof body?.name === 'string') {
				artifact.name = body.name;
			}
			if (typeof body?.body === 'string') {
				artifact.body = body.body;
			}
			artifact.updated_at = '2026-03-01T00:00:00Z';
			artifact.versions.push({
				version: artifact.versions.length + 1,
				name: artifact.name,
				body: artifact.body,
				body_html: `<p>${artifact.body}</p>`,
				created_at: artifact.updated_at,
				actor: actor,
			});
			return Response.json(raw(artifact));
		}

		assert.equal(init?.method, 'DELETE');
		artifacts.delete(number);
		return new Response(null, { status: 204 });
	};
	runtime.http.fetch = async (url, init) => {
		calls.total++;
		const target = String(url);
		if (target.startsWith(`${api}/repos/`)) {
			const headers = new Headers(init?.headers);
			assert.equal(headers.get('authorization'), 'Bearer chosen');
			assert.equal(headers.get('x-github-api-version'), '2026-03-10');
			assert.ok(init && 'cache' in init);
			assert.equal(init.cache, 'no-store');
			rest.push({ method: init?.method ?? 'GET', url: target, redirect: init?.redirect });
			if (init?.method !== 'GET') return mutate(target, init);

			assert.equal(init.redirect, 'manual');
			const { pathname, searchParams } = new URL(target);
			const perPage = Number(searchParams.get('per_page') ?? 30);
			const page = Number(searchParams.get('page') ?? 1);
			const single = /\/artifacts\/(\d+)$/.exec(pathname);
			if (single != null) {
				if (state.moved === 'error') return Response.error();
				if (state.moved === 'opaque') {
					const opaque = Response.error();
					Object.defineProperty(opaque, 'type', { value: 'opaqueredirect' });
					return opaque;
				}

				if (state.moved != null) return new Response(null, { status: 301, headers: { location: state.moved } });

				const artifact = artifacts.get(Number(single[1]));
				return artifact == null
					? Response.json({ message: 'Not Found' }, { status: 404 })
					: serve(artifact, perPage, page);
			}

			if (state.list != null) return state.list();

			const type = searchParams.get('type');
			const all = [...artifacts.values()]
				.filter(a => type == null || a.type === type)
				.sort((a, b) => a.number - b.number);
			const items = all.slice((page - 1) * perPage, page * perPage).map(raw);
			const link: Record<string, string> =
				page * perPage < all.length ? { link: `<${target}&page=${page + 1}>; rel="next"` } : {};
			return Response.json(items, { headers: link });
		}

		assert.equal(target, `${api}/graphql`);
		const message = parse(init);
		reads.push(message);
		if (message.viewer) return Response.json({ data: { viewer: { login: 'Viewer' } } });

		assert.match(message.query, /^query GetIssueArtifactTarget\(/);
		return Response.json(
			{ data: { viewer: viewer, repository: { ...repository, issue: subject, ...state.target } } },
			{ headers: { 'X-OAuth-Scopes': state.scopes } },
		);
	};
	runtime.http.fetchMutation = async (url, init, intent) => {
		calls.total++;
		assert.equal(intent, 'mutation');
		assert.equal(new Headers(init.headers).get('authorization'), 'Bearer chosen');
		return mutate(String(url), init);
	};
	return {
		runtime: runtime,
		manager: manager,
		configured: configured,
		calls: calls,
		artifacts: artifacts,
		state: state,
		reads: reads,
		writes: writes,
		rest: rest,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('IntegrationManager GitHub issue artifacts', () => {
	test('lists and reads artifacts by number with REST pages bound to the proof', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const first = await ctx.manager.getIssueArtifacts({ ...target, perPage: 2 });
			assert.ok(first.ok);
			assert.ok(first.connectionProof);
			assert.deepEqual(
				first.artifacts.map(a => [a.number, a.id, a.type, a.name, a.body, a.updatedAt]),
				[
					[1, '1001', 'generic', 'Notes', '# first', '2026-01-02T00:00:00Z'],
					[2, '1002', 'link', 'Design', 'https://example.com/design', '2026-01-01T00:00:00Z'],
				],
			);
			assert.deepEqual(
				{
					page: first.page,
					perPage: first.perPage,
					hasNextPage: first.hasNextPage,
					write: first.capabilities.write,
				},
				{ page: 1, perPage: 2, hasNextPage: true, write: 'allowed' },
			);
			assert.deepEqual(without(without(first, 'connectionProof'), 'artifacts'), {
				ok: true,
				issue: receipt,
				...identities,
				page: 1,
				perPage: 2,
				hasNextPage: true,
				capabilities: { write: 'allowed' },
			});
			assert.equal(first.artifacts[0].bodyHtml, '<p># first</p>');

			const scope = { ...selected, expectedConnectionProof: first.connectionProof };
			const paged = { ...scope, issue: { ...issue }, perPage: 2, page: 2 };
			const pending = ctx.manager.getIssueArtifacts(paged);
			paged.issue.number = 8;
			paged.page = 9;
			const second = await pending;
			assert.ok(second.ok);
			assert.deepEqual(
				second.artifacts.map(a => a.number),
				[3],
			);
			assert.equal(second.hasNextPage, false);
			assert.equal(ctx.rest.at(-1)?.url, `${artifactsUrl}?per_page=2&page=2`);
			assert.deepEqual(await ctx.manager.getIssueArtifacts({ ...target, perPage: 2, page: 2 }), invalid);
			assert.deepEqual(
				await ctx.manager.getIssueArtifacts({ ...paged, issue: issue, expectedConnectionProof: 'stale' }),
				{ ok: false, reason: 'no-connection' },
			);

			const links = await ctx.manager.getIssueArtifacts({ ...target, type: 'link' });
			assert.ok(links.ok);
			assert.deepEqual(
				links.artifacts.map(a => a.number),
				[2],
			);
			assert.equal(ctx.rest.at(-1)?.url, `${artifactsUrl}?per_page=30&page=1&type=link`);

			const history = await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1, perPage: 1 });
			assert.ok(history.ok);
			assert.equal(history.artifact.number, 1);
			assert.deepEqual(
				history.versions.map(v => [v.version, v.body, v.actor?.id]),
				[[2, '# first', '41']],
			);
			assert.deepEqual(
				{ totalCount: history.totalCount, hasNextPage: history.hasNextPage, page: history.page },
				{ totalCount: 2, hasNextPage: true, page: 1 },
			);
			const older = await ctx.manager.getIssueArtifact({
				...scope,
				issue: issue,
				artifactNumber: 1,
				perPage: 1,
				page: 2,
			});
			assert.ok(older.ok);
			assert.deepEqual(
				older.versions.map(v => [v.version, v.body]),
				[[1, '# first v1']],
			);
			assert.equal(older.hasNextPage, false);
			assert.deepEqual(without(older, 'connectionProof'), {
				...without(without(older, 'connectionProof'), 'viewer'),
				viewer: viewer,
			});

			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 9 }), {
				ok: false,
				reason: 'not-found',
				detail: 'artifact-not-found',
			});
			assert.ok(ctx.rest.every(r => r.method === 'GET' && r.redirect === 'manual'));
			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('creates, updates and deletes one artifact with a single request each and a separate read-back', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const listed = await ctx.manager.getIssueArtifacts(target);
			assert.ok(listed.ok);
			const scope = { ...selected, expectedConnectionProof: listed.connectionProof };

			const body = '  **new**\r\n<script>alert(1)</script>  \n';
			const add = await ctx.manager.prepareIssueArtifact({
				...scope,
				action: 'create',
				issue: issue,
				name: 'Ré sumé',
				body: body,
			});
			assert.ok(add.ok && add.action === 'create');
			assert.equal(add.connectionProof, listed.connectionProof);
			assert.deepEqual(add.plan, {
				action: 'create',
				issue: issue,
				issueRepositoryId: repository.id,
				viewerId: viewer.id,
				type: 'generic',
				name: 'Ré sumé',
				body: body,
			});
			assert.deepEqual(without(without(add, 'connectionProof'), 'plan'), {
				ok: true,
				action: 'create',
				issue: listed.issue,
				...identities,
			});
			assert.equal(ctx.writes.length, 0);
			const pending = ctx.manager.writeIssueArtifact({ ...scope, ...add.plan });
			add.plan.body = 'changed after the call';
			add.plan.issue.expectedNodeId = 'I_other';
			const created = await pending;
			assert.ok(created.ok && created.action === 'create');
			assert.deepEqual(
				[created.artifact.number, created.artifact.type, created.artifact.name, created.artifact.body],
				[4, 'generic', 'Ré sumé', body],
			);
			assert.deepEqual(without(without(created, 'artifact'), 'issue'), {
				ok: true,
				action: 'create',
				...identities,
			});
			assert.deepEqual(ctx.writes, [
				{ method: 'POST', url: artifactsUrl, body: { type: 'generic', name: 'Ré sumé', body: body } },
			]);
			assert.deepEqual(ctx.rest.at(-1), {
				method: 'GET',
				url: `${artifactsUrl}/4?per_page=1&page=1`,
				redirect: 'manual',
			});

			const request = {
				...scope,
				action: 'update' as const,
				issue: { ...issue },
				artifactNumber: 4,
				name: 'Renamed',
			};
			const preparing = ctx.manager.prepareIssueArtifact(request);
			request.issue.number = 8;
			request.artifactNumber = 1;
			request.name = 'retargeted';
			const change = await preparing;
			assert.ok(change.ok && change.action === 'update');
			assert.equal(change.unchanged, undefined);
			assert.deepEqual(change.plan, {
				action: 'update',
				issue: issue,
				issueRepositoryId: repository.id,
				viewerId: viewer.id,
				artifact: {
					id: '1004',
					number: 4,
					type: 'generic',
					name: 'Ré sumé',
					body: body,
					updatedAt: '2026-01-01T00:00:00Z',
				},
				name: 'Renamed',
			});
			assert.equal(change.artifact.number, 4);
			const renamed = await ctx.manager.writeIssueArtifact({ ...scope, ...change.plan });
			assert.ok(renamed.ok && renamed.action === 'update');
			assert.deepEqual(
				[renamed.artifact.name, renamed.artifact.body, renamed.artifact.type],
				['Renamed', body, 'generic'],
			);
			assert.deepEqual(ctx.writes[1], { method: 'PATCH', url: `${artifactsUrl}/4`, body: { name: 'Renamed' } });

			const both = await ctx.manager.prepareIssueArtifact({
				...scope,
				action: 'update',
				issue: issue,
				artifactNumber: 4,
				name: 'Final',
				body: 'done',
			});
			assert.ok(both.ok && both.action === 'update');
			const edited = await ctx.manager.writeIssueArtifact({ ...scope, ...both.plan });
			assert.ok(edited.ok && edited.action === 'update');
			assert.deepEqual(ctx.writes[2], {
				method: 'PATCH',
				url: `${artifactsUrl}/4`,
				body: { name: 'Final', body: 'done' },
			});
			const history = await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 4 });
			assert.ok(history.ok);
			assert.deepEqual(
				history.versions.map(v => [v.version, v.name, v.body]),
				[
					[3, 'Final', 'done'],
					[2, 'Renamed', body],
					[1, 'Ré sumé', body],
				],
			);

			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({
					...scope,
					action: 'update',
					issue: issue,
					artifactNumber: 2,
					body: 'nope',
				}),
				{ ok: false, reason: 'invalid-input', detail: 'link-invalid' },
			);
			const relink = await ctx.manager.prepareIssueArtifact({
				...scope,
				action: 'update',
				issue: issue,
				artifactNumber: 2,
				body: 'https://example.com/v2',
			});
			assert.ok(relink.ok && relink.action === 'update');
			const relinked = await ctx.manager.writeIssueArtifact({ ...scope, ...relink.plan });
			assert.ok(relinked.ok && relinked.action === 'update');
			assert.deepEqual([relinked.artifact.type, relinked.artifact.body], ['link', 'https://example.com/v2']);
			assert.deepEqual(ctx.writes[3], {
				method: 'PATCH',
				url: `${artifactsUrl}/2`,
				body: { body: 'https://example.com/v2' },
			});

			const remove = await ctx.manager.prepareIssueArtifact({
				...scope,
				action: 'delete',
				issue: issue,
				artifactNumber: 4,
			});
			assert.ok(remove.ok && remove.action === 'delete');
			assert.equal(remove.artifact.name, 'Final');
			assert.deepEqual(remove.plan.artifact, {
				id: '1004',
				number: 4,
				type: 'generic',
				name: 'Final',
				body: 'done',
				updatedAt: '2026-03-01T00:00:00Z',
			});
			const removed = await ctx.manager.writeIssueArtifact({ ...scope, ...remove.plan });
			assert.deepEqual(removed, {
				ok: true,
				action: 'delete',
				issue: listed.issue,
				...identities,
				artifact: { id: '1004', number: 4 },
			});
			assert.deepEqual(ctx.writes[4], { method: 'DELETE', url: `${artifactsUrl}/4`, body: undefined });
			assert.equal(ctx.writes.length, 5);
			assert.deepEqual(ctx.rest.at(-1), {
				method: 'GET',
				url: `${artifactsUrl}/4?per_page=1&page=1`,
				redirect: 'manual',
			});
			assert.equal(ctx.artifacts.has(4), false);
			assert.deepEqual(await ctx.manager.writeIssueArtifact({ ...scope, ...remove.plan }), {
				...notSent,
				reason: 'not-found',
				detail: 'artifact-not-found',
			});
			assert.equal(ctx.writes.length, 5);
			assert.ok(ctx.writes.every(w => w.body === undefined || !('type' in w.body) || w.method === 'POST'));
		} finally {
			ctx.dispose();
		}
	});

	test('refuses a pull request, a moved issue, a changed approval and reports storage outages as unavailable', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 });
			assert.ok(prep.ok && prep.action === 'delete');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const restBefore = ctx.rest.length;

			ctx.state.target = { issue: { ...subject, __typename: 'PullRequest' } };
			const pullRequest = { ok: false, reason: 'unsupported', detail: 'pull-request' };
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target), pullRequest);
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }), pullRequest);
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: 'x', body: 'y' }),
				pullRequest,
			);
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), { ...notSent, ...pullRequest });
			assert.equal(ctx.rest.length, restBefore);

			ctx.state.target = { issue: null };
			ctx.state.moved = `${api}/repos/Org/Archive/issues/9/artifacts/1`;
			const moved = {
				ok: false,
				reason: 'not-found',
				detail: 'issue-moved',
				movedTo: { owner: 'Org', repo: 'Archive', number: 9, artifactNumber: 1 },
			};
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }), moved);
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 }),
				moved,
			);
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), { ...notSent, ...moved });
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target), { ok: false, reason: 'not-found' });
			ctx.state.moved = 'opaque';
			const movedOpaque = { ok: false, reason: 'not-found', detail: 'issue-moved' };
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }), movedOpaque);
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 }),
				movedOpaque,
			);
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), { ...notSent, ...movedOpaque });
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target), { ok: false, reason: 'not-found' });
			ctx.state.moved = 'error';
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }), {
				ok: false,
				reason: 'unknown',
			});
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 }),
				{ ok: false, reason: 'unknown' },
			);
			ctx.state.moved = 'https://elsewhere.example/repos/Org/Archive/issues/9/artifacts/1';
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }), {
				ok: false,
				reason: 'unknown',
			});
			ctx.state.moved = undefined;
			ctx.state.target = {};
			assert.equal(ctx.writes.length, 0);

			const current = ctx.artifacts.get(1);
			assert.ok(current);
			for (const [change, detail] of [
				[{ body: 'edited by someone else' }, 'artifact-changed'],
				[{ name: 'Renamed elsewhere' }, 'artifact-changed'],
				[{ updated_at: '2026-02-01T00:00:00Z' }, 'artifact-changed'],
				[{ type: 'plan' }, 'artifact-changed'],
			] as const) {
				ctx.artifacts.set(1, { ...current, ...change });
				assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), {
					...notSent,
					reason: 'conflict',
					detail: detail,
				});
			}

			ctx.artifacts.set(1, current);
			assert.deepEqual(await ctx.manager.writeIssueArtifact({ ...approved, viewerId: 'U_other' }), {
				...notSent,
				reason: 'conflict',
				detail: 'viewer-changed',
			});
			assert.deepEqual(await ctx.manager.writeIssueArtifact({ ...approved, issueRepositoryId: 'R_other' }), {
				...notSent,
				reason: 'conflict',
				detail: 'repository-changed',
			});
			ctx.state.target = { id: 'R_moved', nameWithOwner: 'Org/Planning' };
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), {
				...notSent,
				reason: 'conflict',
				detail: 'repository-changed',
			});
			ctx.state.target = {};

			const same = await ctx.manager.prepareIssueArtifact({
				...target,
				action: 'update',
				artifactNumber: 1,
				name: 'Notes',
				body: '# first',
			});
			assert.ok(same.ok && same.action === 'update');
			assert.equal(same.unchanged, true);
			const kept = await ctx.manager.writeIssueArtifact({
				...selected,
				...same.plan,
				expectedConnectionProof: same.connectionProof,
			});
			assert.ok(kept.ok && kept.action === 'update');
			assert.equal(kept.unchanged, true);
			assert.equal(kept.artifact.body, '# first');

			ctx.state.scopes = '';
			const denied = await ctx.manager.getIssueArtifacts(target);
			assert.ok(denied.ok);
			assert.equal(denied.capabilities.write, 'denied');
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: 'x', body: 'y' }),
				{ ok: false, reason: 'forbidden' },
			);
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), { ...notSent, reason: 'forbidden' });
			ctx.state.scopes = 'repo';

			ctx.state.list = () =>
				Response.json({ message: 'Artifact storage is temporarily unavailable' }, { status: 503 });
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target), { ok: false, reason: 'unavailable' });
			ctx.state.list = () => Response.json({ message: 'Server Error' }, { status: 500 });
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target), { ok: false, reason: 'unknown' });
			ctx.state.list = undefined;

			assert.equal(ctx.writes.length, 0);
			assert.equal(ctx.artifacts.size, 3);
		} finally {
			ctx.dispose();
		}
	});

	test('requires the selected GitHub.com connection, login and approval proof before dispatch', async () => {
		const ctx = await setup();
		try {
			const prep = await ctx.manager.prepareIssueArtifact({
				...selected,
				action: 'delete',
				issue: issue,
				artifactNumber: 1,
			});
			assert.ok(prep.ok && prep.action === 'delete');
			const input: IssueArtifactWriteOptions = {
				...selected,
				...prep.plan,
				expectedConnectionProof: prep.connectionProof,
			};
			for (const [override, reason] of [
				[{ providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise }, 'unsupported'],
				[{ connectionId: 'primary' }, 'no-connection'],
				[{ connectionId: 'missing' }, 'no-connection'],
				[{ connectionId: '' }, 'invalid-input'],
				[{ expectedLogin: 'wrong' }, 'no-connection'],
				[{ expectedConnectionProof: 'stale' }, 'no-connection'],
				[{ expectedConnectionProof: '' }, 'invalid-input'],
			] as const) {
				assert.deepEqual(await ctx.manager.writeIssueArtifact({ ...input, ...override }), {
					...notSent,
					reason: reason,
				});
			}

			assert.deepEqual(await ctx.manager.writeIssueArtifact(undefined as never), {
				...notSent,
				reason: 'invalid-input',
			});
			for (const read of [
				ctx.manager.prepareIssueArtifact(undefined as never),
				ctx.manager.getIssueArtifacts(undefined as never),
				ctx.manager.getIssueArtifact(undefined as never),
			]) {
				assert.deepEqual(await read, invalid);
			}

			const enterprise = {
				...selected,
				providerId: GitSelfManagedHostIntegrationId.CloudGitHubEnterprise,
				issue: issue,
			};
			const unsupported = { ok: false, reason: 'unsupported' };
			assert.deepEqual(await ctx.manager.getIssueArtifacts(enterprise), unsupported);
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...enterprise, artifactNumber: 1 }), unsupported);
			assert.deepEqual(
				await ctx.manager.prepareIssueArtifact({ ...enterprise, action: 'delete', artifactNumber: 1 }),
				unsupported,
			);

			assert.equal(ctx.writes.length, 0);
			assert.ok(ctx.artifacts.has(1));
		} finally {
			ctx.dispose();
		}
	});

	test('rechecks the host selection after preflight and withholds a receipt on retirement during dispatch', async () => {
		const ctx = await setup();
		try {
			let current = true;
			let captured: (() => boolean) | undefined;
			const prep = await ctx.manager.prepareIssueArtifact(
				{ ...selected, action: 'delete', issue: issue, artifactNumber: 1 },
				() => current,
				check => {
					captured = check;
				},
			);
			assert.ok(prep.ok && prep.action === 'delete');
			assert.ok(captured);
			assert.equal(captured(), true);
			const input = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (url, init) => {
				const result = await read(url, init);
				if (typeof init?.body === 'string' && !parse(init).viewer) {
					current = false;
				}

				return result;
			};
			let capturedOnWrite: (() => boolean) | undefined;
			assert.deepEqual(
				await ctx.manager.writeIssueArtifact(
					input,
					() => current,
					check => {
						capturedOnWrite = check;
					},
				),
				{ ...notSent, reason: 'no-connection' },
			);
			assert.equal(ctx.writes.length, 0);
			assert.equal(captured(), false);
			assert.ok(capturedOnWrite);
			assert.equal(capturedOnWrite(), false);
			current = true;
			assert.equal(capturedOnWrite(), true);

			ctx.runtime.http.fetch = read;
			current = true;
			const write = ctx.runtime.http.fetchMutation;
			assert.ok(write);
			ctx.runtime.http.fetchMutation = async (...args) => {
				const result = await write(...args);
				current = false;
				return result;
			};
			assert.deepEqual(await ctx.manager.writeIssueArtifact(input, () => current), {
				ok: false,
				reason: 'unknown',
				outcome: 'unconfirmed',
			});
			assert.equal(ctx.writes.length, 1);
			assert.equal(ctx.artifacts.has(1), false);
		} finally {
			ctx.dispose();
		}
	});

	for (const transport of ['fetch', 'fetchMutation'] as const) {
		for (const action of ['create', 'update', 'delete'] as const) {
			test(`does not replay a lost ${action} response over ${transport}`, async () => {
				const ctx = await setup();
				try {
					const target = { ...selected, issue: issue };
					const prep = await ctx.manager.prepareIssueArtifact(
						action === 'create'
							? { ...target, action: action, name: 'Once', body: 'once' }
							: action === 'update'
								? { ...target, action: action, artifactNumber: 1, body: 'once' }
								: { ...target, action: action, artifactNumber: 1 },
					);
					assert.ok(prep.ok);
					const attempts: { method?: string; redirect?: string; intent?: string }[] = [];
					const lose = (init: RequestInit | undefined, intent?: string): never => {
						attempts.push({ method: init?.method, redirect: init?.redirect, intent: intent });
						throw new TypeError('fetch failed');
					};
					if (transport === 'fetchMutation') {
						ctx.runtime.http.fetchMutation = async (_url, init, intent) => lose(init, intent);
					} else {
						delete ctx.runtime.http.fetchMutation;
						const read = ctx.runtime.http.fetch;
						ctx.runtime.http.fetch = async (url, init) =>
							init?.method != null && init.method !== 'GET' && String(url).startsWith(artifactsUrl)
								? lose(init)
								: read(url, init);
					}

					const result = await ctx.manager.writeIssueArtifact({
						...selected,
						...prep.plan,
						expectedConnectionProof: prep.connectionProof,
					});
					assert.deepEqual(result, { ok: false, reason: 'unknown', outcome: 'unconfirmed' });
					assert.deepEqual(attempts, [
						{
							method: { create: 'POST', update: 'PATCH', delete: 'DELETE' }[action],
							redirect: 'error',
							intent: transport === 'fetchMutation' ? 'mutation' : undefined,
						},
					]);
					assert.equal(ctx.artifacts.get(1)?.body, '# first');
					assert.equal(ctx.artifacts.size, 3);
				} finally {
					ctx.dispose();
				}
			});
		}
	}

	for (const action of ['create', 'update', 'delete'] as const) {
		test(`reports unconfirmed with the artifact number when the read-back contradicts the ${action}`, async () => {
			const ctx = await setup();
			try {
				const target = { ...selected, issue: issue };
				const prep = await ctx.manager.prepareIssueArtifact(
					action === 'create'
						? { ...target, action: action, name: 'Once', body: 'approved' }
						: action === 'update'
							? { ...target, action: action, artifactNumber: 1, body: 'approved' }
							: { ...target, action: action, artifactNumber: 1 },
				);
				assert.ok(prep.ok);
				const number = action === 'create' ? 4 : 1;
				const write = ctx.runtime.http.fetchMutation;
				assert.ok(write);
				ctx.runtime.http.fetchMutation = async (...args) => {
					const result = await write(...args);
					if (action === 'delete') {
						ctx.artifacts.set(1, stored(1, 'generic', 'Notes', 'restored'));
					} else {
						const current = ctx.artifacts.get(number);
						assert.ok(current);
						current.body = 'someone else wrote this';
					}

					return result;
				};
				assert.deepEqual(
					await ctx.manager.writeIssueArtifact({
						...selected,
						...prep.plan,
						expectedConnectionProof: prep.connectionProof,
					}),
					{ ok: false, reason: 'unknown', outcome: 'unconfirmed', artifactNumber: number },
				);
				assert.equal(ctx.writes.length, 1);
			} finally {
				ctx.dispose();
			}
		});
	}

	test('reports a refused request as rejected without a replay', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueArtifact({
				...target,
				action: 'create',
				name: 'Once',
				body: 'once',
			});
			assert.ok(prep.ok);
			for (const [status, reason] of [
				[422, 'invalid-input'],
				[403, 'forbidden'],
				[404, 'not-found'],
				[503, 'unavailable'],
			] as const) {
				let sent = 0;
				ctx.runtime.http.fetchMutation = async () => {
					sent++;
					return Response.json({ message: 'provider wording for token chosen' }, { status: status });
				};
				const result = await ctx.manager.writeIssueArtifact({
					...selected,
					...prep.plan,
					expectedConnectionProof: prep.connectionProof,
				});
				assert.deepEqual(result, {
					ok: false,
					reason: reason,
					outcome: status < 500 ? 'rejected' : 'unconfirmed',
				});
				assert.equal(sent, 1);
			}

			assert.equal(ctx.artifacts.size, 3);
		} finally {
			ctx.dispose();
		}
	});

	test('refuses a malformed request before any request, even with a valid identity and proof', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueArtifact({
				...target,
				action: 'update',
				artifactNumber: 1,
				body: 'approved',
			});
			assert.ok(prep.ok && prep.action === 'update');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const before = ctx.calls.total;
			const write = (input: unknown) => ctx.manager.writeIssueArtifact(input as never);
			for (const input of [
				{ ...approved, body: null },
				{ ...approved, body: 7 },
				{ ...approved, body: () => 'never' },
				{ ...approved, name: 7 },
				without(approved, 'artifact'),
				{ ...approved, artifact: { ...approved.artifact, id: '' } },
				{ ...approved, artifact: without(approved.artifact, 'updatedAt') },
				{ ...approved, artifact: { ...approved.artifact, number: 0 } },
				{ ...approved, artifact: { ...approved.artifact, type: 'bogus' } },
				{ ...approved, artifact: { ...approved.artifact, body: undefined } },
				{ ...approved, artifact: without(approved.artifact, 'name') },
				{ ...approved, issue: { ...approved.issue, number: 2_147_483_648 } },
				without(approved, 'issueRepositoryId'),
				without(approved, 'viewerId'),
				without(approved, 'action'),
				{ ...approved, action: 'purge' },
				without(approved, 'issue'),
				{ ...approved, issue: without(approved.issue, 'expectedNodeId') },
				{ ...approved, issue: { ...approved.issue, owner: '..' } },
				{ ...approved, issue: { ...approved.issue, number: 0 } },
				without(approved, 'expectedLogin'),
				without(approved, 'expectedConnectionProof'),
				{ ...approved, action: 'create', type: 'generic', name: 'x', body: undefined },
				{ ...approved, action: 'create', type: 'generic', body: 'x' },
				{ ...approved, action: 'delete', artifact: undefined },
				undefined,
				null,
			]) {
				assert.deepEqual(await write(input), { ...notSent, reason: 'invalid-input' }, JSON.stringify(input));
			}

			const link = { ...approved, artifact: { ...approved.artifact, type: 'link' as const } };
			for (const [input, detail] of [
				[{ ...approved, body: ' \n\u00a0' }, 'body-blank'],
				[{ ...approved, name: ' Leading' }, 'name-invalid'],
				[{ ...approved, name: 'Trailing.' }, 'name-invalid'],
				[{ ...approved, name: 'a/b' }, 'name-invalid'],
				[{ ...approved, name: 'a'.repeat(256) }, 'name-invalid'],
				[{ ...approved, name: '' }, 'name-invalid'],
				[without(approved, 'body'), 'nothing-to-change'],
				[{ ...approved, body: undefined }, 'nothing-to-change'],
				[{ ...link, body: 'ftp://example.com' }, 'link-invalid'],
				[{ ...link, body: 'https://example.com/a b' }, 'link-invalid'],
				[{ ...approved, action: 'create', type: 'bogus', name: 'x', body: 'y' }, 'type-invalid'],
				[{ ...approved, action: 'create', name: 'x', body: 'y' }, 'type-invalid'],
				[{ ...approved, action: 'create', type: 'link', name: 'x', body: 'nope' }, 'link-invalid'],
			] as const) {
				assert.deepEqual(
					await write(input),
					{ ...notSent, reason: 'invalid-input', detail: detail },
					JSON.stringify(input),
				);
			}

			const remove = { ...target, action: 'delete', artifactNumber: 1 };
			for (const pending of [
				ctx.manager.getIssueArtifacts(undefined as never),
				ctx.manager.getIssueArtifacts(without(target, 'issue') as never),
				ctx.manager.getIssueArtifacts({ ...target, perPage: 0 }),
				ctx.manager.getIssueArtifacts({ ...target, perPage: 101 }),
				ctx.manager.getIssueArtifacts({ ...target, perPage: 1.5 }),
				ctx.manager.getIssueArtifacts({ ...target, page: 0 }),
				ctx.manager.getIssueArtifacts({ ...target, page: 2_147_483_648 }),
				ctx.manager.getIssueArtifacts({ ...target, page: 2 }),
				ctx.manager.getIssueArtifacts({
					...target,
					page: 2,
					expectedConnectionProof: prep.connectionProof,
					issue: without(issue, 'expectedNodeId') as never,
				}),
				ctx.manager.getIssueArtifacts({ ...target, issue: { ...issue, number: 0 } }),
				ctx.manager.getIssueArtifacts({ ...target, issue: { ...issue, repo: 'a/b' } }),
				ctx.manager.getIssueArtifact(undefined as never),
				ctx.manager.getIssueArtifact(target as never),
				ctx.manager.getIssueArtifact({ ...target, artifactNumber: 0 }),
				ctx.manager.getIssueArtifact({ ...target, artifactNumber: '1' } as never),
				ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1, perPage: 101 }),
				ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1, page: 2 }),
				ctx.manager.prepareIssueArtifact(undefined as never),
				ctx.manager.prepareIssueArtifact({ ...target, action: 'update', artifactNumber: 1, body: 7 } as never),
				ctx.manager.prepareIssueArtifact({ ...target, action: 'create', body: 'y' } as never),
				ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: 'x' } as never),
				ctx.manager.prepareIssueArtifact({ ...target, action: 'delete' } as never),
				ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: '1' } as never),
				ctx.manager.prepareIssueArtifact({ ...remove, action: 'purge' } as never),
				ctx.manager.prepareIssueArtifact(without(remove, 'expectedLogin') as never),
				ctx.manager.prepareIssueArtifact(without(remove, 'issue') as never),
			]) {
				assert.deepEqual(await pending, invalid);
			}

			for (const [pending, detail] of [
				[ctx.manager.getIssueArtifacts({ ...target, type: 'bogus' as never }), 'type-invalid'],
				[
					ctx.manager.prepareIssueArtifact({
						...target,
						action: 'create',
						type: 'bogus' as never,
						name: 'x',
						body: 'y',
					}),
					'type-invalid',
				],
				[
					ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: ' x', body: 'y' }),
					'name-invalid',
				],
				[ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: 'x', body: ' ' }), 'body-blank'],
				[
					ctx.manager.prepareIssueArtifact({
						...target,
						action: 'create',
						type: 'link',
						name: 'x',
						body: 'nope',
					}),
					'link-invalid',
				],
				[
					ctx.manager.prepareIssueArtifact({ ...target, action: 'update', artifactNumber: 1 }),
					'nothing-to-change',
				],
				[
					ctx.manager.prepareIssueArtifact({ ...target, action: 'update', artifactNumber: 1, name: 'a-' }),
					'name-invalid',
				],
			] as const) {
				assert.deepEqual(await pending, { ...invalid, detail: detail });
			}

			const tainted = await write(undefined);
			Object.assign(tainted, { ok: true, reason: 'conflict', detail: 'artifact-changed', artifactNumber: 1 });
			const first = await ctx.manager.getIssueArtifacts(undefined as never);
			Object.assign(first, { ok: true, detail: 'pull-request' });
			const blank = await write({ ...approved, body: ' ' });
			Object.assign(blank, { detail: 'nothing-to-change' });
			assert.deepEqual(await write(undefined), { ...notSent, reason: 'invalid-input' });
			assert.deepEqual(await ctx.manager.getIssueArtifacts(undefined as never), invalid);
			assert.deepEqual(await ctx.manager.getIssueArtifact(undefined as never), invalid);
			assert.deepEqual(await ctx.manager.prepareIssueArtifact(undefined as never), invalid);
			assert.deepEqual(await write({ ...approved, body: ' ' }), {
				...notSent,
				reason: 'invalid-input',
				detail: 'body-blank',
			});

			assert.equal(ctx.calls.total, before);
			assert.equal(ctx.artifacts.get(1)?.body, '# first');
		} finally {
			ctx.dispose();
		}
	});

	test('accepts the widest page and name, and binds reads to the proof and the host session', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const widest = await ctx.manager.getIssueArtifacts({ ...target, perPage: 100 });
			assert.ok(widest.ok);
			assert.equal(ctx.rest.at(-1)?.url, `${artifactsUrl}?per_page=100&page=1`);
			const longest = `Ü${'a'.repeat(253)}9`;
			const add = await ctx.manager.prepareIssueArtifact({
				...target,
				action: 'create',
				type: 'embedded_html',
				name: longest,
				body: '<b>x</b>',
			});
			assert.ok(add.ok && add.action === 'create');
			assert.deepEqual([add.plan.name, add.plan.type], [longest, 'embedded_html']);

			const disconnected = { ok: false, reason: 'no-connection' };
			const lookup = { ...target, artifactNumber: 1 };
			const remove = { ...lookup, action: 'delete' as const };
			let before = ctx.calls.total;
			const stale = { expectedConnectionProof: 'stale' };
			assert.deepEqual(await ctx.manager.getIssueArtifacts({ ...target, ...stale }), disconnected);
			assert.deepEqual(await ctx.manager.getIssueArtifact({ ...lookup, ...stale }), disconnected);
			assert.deepEqual(await ctx.manager.prepareIssueArtifact({ ...remove, ...stale }), disconnected);
			assert.equal(ctx.calls.total, before);
			assert.deepEqual(await ctx.manager.getIssueArtifacts(target, () => false), disconnected);
			assert.deepEqual(await ctx.manager.getIssueArtifact(lookup, () => false), disconnected);
			assert.deepEqual(await ctx.manager.prepareIssueArtifact(remove, () => false), disconnected);
			assert.equal(ctx.calls.total, before);

			let current = true;
			const read = ctx.runtime.http.fetch;
			ctx.runtime.http.fetch = async (url, init) => {
				const result = await read(url, init);
				current = typeof init?.body === 'string' && parse(init).viewer;
				return result;
			};
			for (const pending of [
				() => ctx.manager.getIssueArtifacts(target, () => current),
				() => ctx.manager.getIssueArtifact(lookup, () => current),
				() => ctx.manager.prepareIssueArtifact(remove, () => current),
			]) {
				current = true;
				before = ctx.calls.total;
				assert.deepEqual(await pending(), disconnected);
				assert.ok(ctx.calls.total > before);
			}

			assert.equal(ctx.writes.length, 0);
		} finally {
			ctx.dispose();
		}
	});

	test('stops when the credential no longer matches the approval', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 });
			assert.ok(prep.ok && prep.action === 'delete');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			await ctx.configured.storeSession(selected.providerId, {
				id: 'selected',
				accessToken: 'rotated',
				account: { id: 'selected', label: 'selected' },
				scopes: ['repo'],
				cloud: true,
				type: 'oauth',
				domain: 'github.com',
			});
			const before = ctx.calls.total;
			assert.deepEqual(await ctx.manager.writeIssueArtifact(approved), { ...notSent, reason: 'no-connection' });
			assert.equal(ctx.calls.total, before);
			assert.equal(ctx.writes.length, 0);
			assert.ok(ctx.artifacts.has(1));
		} finally {
			ctx.dispose();
		}
	});

	test('keeps provider messages and the credential out of every failure', async () => {
		const ctx = await setup();
		try {
			const target = { ...selected, issue: issue };
			const prep = await ctx.manager.prepareIssueArtifact({ ...target, action: 'delete', artifactNumber: 1 });
			assert.ok(prep.ok && prep.action === 'delete');
			const approved = { ...selected, ...prep.plan, expectedConnectionProof: prep.connectionProof };
			const leak = 'provider detail for token chosen';
			const replies = [
				() => Response.json({ message: leak }, { status: 403 }),
				() => Response.json({ message: leak }, { status: 500 }),
				() => new Response(leak, { status: 502 }),
				() => new Response(null, { status: 301, headers: { location: `https://evil.example/${leak}` } }),
				(): never => {
					throw new Error(leak);
				},
			];
			for (const reply of replies) {
				ctx.runtime.http.fetchMutation = async () => reply();
				const result = await ctx.manager.writeIssueArtifact(approved);
				assert.equal(result.ok, false);
				assert.doesNotMatch(JSON.stringify(result), /provider detail|chosen|evil/);
			}

			const read = ctx.runtime.http.fetch;
			for (const reply of replies.slice(1)) {
				ctx.runtime.http.fetch = async (url, init) =>
					typeof init?.body === 'string' && parse(init).viewer ? read(url, init) : reply();
				for (const result of [
					await ctx.manager.getIssueArtifacts(target),
					await ctx.manager.getIssueArtifact({ ...target, artifactNumber: 1 }),
					await ctx.manager.prepareIssueArtifact({ ...target, action: 'create', name: 'x', body: 'y' }),
					await ctx.manager.writeIssueArtifact(approved),
				]) {
					assert.equal(result.ok, false);
					assert.doesNotMatch(JSON.stringify(result), /provider detail|chosen|evil/);
				}
			}

			assert.ok(ctx.artifacts.has(1));
		} finally {
			ctx.dispose();
		}
	});
});
