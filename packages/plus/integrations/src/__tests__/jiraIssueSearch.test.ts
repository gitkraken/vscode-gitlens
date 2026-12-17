import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { IssuesCloudHostIntegrationId, IssuesSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationService as createIntegrationManager } from '../integrationService.js';
import type { IssuesIntegration } from '../models/issuesIntegration.js';
import type { FakeRuntime } from './fakeRuntime.js';
import { createFakeRuntime } from './fakeRuntime.js';

/**
 * `searchIssuesPage` on Jira Cloud and Data Center, against the real provider-apis request builder: which JQL each
 * scope and criterion becomes, and how one cursor walks every site and project chunk.
 */

type Manager = ReturnType<typeof createIntegrationManager>;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status: status, headers: { 'content-type': 'application/json' } });
}

function rawIssue(baseUrl: string, key: string, projectId: string) {
	const user = { accountId: 'other', name: 'other', displayName: 'Other', avatarUrls: {} };
	const id = String(Math.abs([...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)));
	return {
		id: id,
		key: key,
		self: `${baseUrl}/rest/api/2/issue/${id}`,
		fields: {
			assignee: user,
			comment: { total: 0, comments: [] },
			components: [],
			created: '2026-01-01T00:00:00.000+0000',
			creator: user,
			description: null,
			fixVersions: [],
			issuetype: { name: 'Task' },
			labels: [],
			project: { id: projectId, key: key.split('-')[0], name: key.split('-')[0] },
			status: {
				id: '1',
				name: 'To Do',
				statusCategory: { id: 2, colorName: 'blue-gray', key: 'new', name: 'To Do' },
			},
			summary: `Summary of ${key}`,
			updated: '2026-01-02T00:00:00.000+0000',
			votes: { votes: 0 },
		},
	};
}

function withSession(integration: IssuesIntegration, session: ProviderAuthenticationSession): void {
	(integration as unknown as { _session: ProviderAuthenticationSession })._session = session;
}

const sites = [
	{ id: 'site-1', name: 'site-2', url: 'https://one.atlassian.net', avatarUrl: '' },
	{ id: 'site-2', name: 'two', url: 'https://two.atlassian.net', avatarUrl: '' },
];
const cloudProjects: Record<string, { id: string; key: string; name: string }[]> = {
	'site-1': [
		{ id: '101', key: 'OPS', name: 'Operations' },
		{ id: '102', key: 'WEB', name: 'Web' },
	],
	'site-2': [{ id: '201', key: 'APP', name: 'App' }],
};

type Search = { site: string; jql: string; cursor: string | null; maxResults: string | null };

/**
 * A Cloud account with two sites. Each search answers one issue per project it names; a search of `site-1` pages
 * once (`nextPageToken`) so a cursor has to continue inside a site before moving on to the next one.
 */
async function connectCloud(
	runtime: FakeRuntime,
	failingSite?: string,
	respond?: (pathname: string, url: URL) => Response | undefined,
): Promise<{ manager: Manager; searches: Search[]; discoveries: Set<string> }> {
	const discoveries = new Set<string>();
	const searches: Search[] = [];
	runtime.http.fetch = input => {
		const url = new URL(input.toString());
		const pathname = url.pathname.replace(/\/{2,}/g, '/');
		const response = respond?.(pathname, url);
		if (response != null) return Promise.resolve(response);

		if (pathname === '/oauth/token/accessible-resources') {
			return Promise.resolve(jsonResponse(sites.map(s => ({ ...s, scopes: [] }))));
		}

		const match = /^\/ex\/jira\/([^/]+)(\/.*)$/.exec(pathname);
		if (match == null) return Promise.resolve(jsonResponse({ errorMessages: ['unexpected'] }, 404));

		const [, site, path] = match;
		const baseUrl = sites.find(s => s.id === site)!.url;
		switch (path) {
			case '/rest/api/2/myself':
				return Promise.resolve(
					jsonResponse({ accountId: `me-${site}`, displayName: 'Me', avatarUrls: { '48x48': '' } }),
				);
			case '/rest/api/2/field':
				return Promise.resolve(jsonResponse([]));
			case '/rest/api/2/project/search':
				discoveries.add(site);
				if (site === failingSite) return Promise.resolve(jsonResponse({ errorMessages: ['forbidden'] }, 403));

				return Promise.resolve(
					jsonResponse({
						startAt: 0,
						isLast: true,
						values: url.searchParams.has('startAt') ? [] : cloudProjects[site],
					}),
				);
			case '/rest/api/2/search/jql': {
				const jql = url.searchParams.get('jql') ?? '';
				const cursor = url.searchParams.get('nextPageToken');
				searches.push({ site: site, jql: jql, cursor: cursor, maxResults: url.searchParams.get('maxResults') });
				const projects = cloudProjects[site].filter(p => jql.includes(`project = "${p.key}"`));
				const issues = projects.map(p => rawIssue(baseUrl, `${p.key}-${cursor == null ? 1 : 2}`, p.id));
				const more = site === 'site-1' && cursor == null;
				return Promise.resolve(jsonResponse({ issues: issues, ...(more ? { nextPageToken: 'tok-2' } : {}) }));
			}
		}
		return Promise.resolve(jsonResponse({ errorMessages: [`unexpected ${path}`] }, 404));
	};

	const manager = createIntegrationManager(runtime);
	const integration = await manager.get(IssuesCloudHostIntegrationId.Jira);
	withSession(integration, {
		id: 'primary',
		accessToken: 'tok',
		account: { id: 'me', label: 'me' },
		scopes: [],
		cloud: true,
		type: 'oauth',
		domain: 'atlassian.net',
	});
	return { manager: manager, searches: searches, discoveries: discoveries };
}

const serverDomain = 'jira.example.com';

async function connectServer(runtime: FakeRuntime): Promise<{ manager: Manager; searches: Search[] }> {
	const searches: Search[] = [];
	const baseUrl = `https://${serverDomain}`;
	const projects = [
		{ id: '101', key: 'OPS', name: 'Operations' },
		{ id: '102', key: 'WEB', name: 'Web' },
	];
	runtime.http.fetch = input => {
		const url = new URL(input.toString());
		switch (url.pathname) {
			case '/rest/api/2/myself':
				return Promise.resolve(
					jsonResponse({ key: 'JIRAUSER1', name: 'me', displayName: 'Me', avatarUrls: { '48x48': '' } }),
				);
			case '/rest/api/2/field':
				return Promise.resolve(jsonResponse([]));
			case '/rest/api/2/project':
				return Promise.resolve(jsonResponse(projects));
			case '/rest/api/2/search': {
				const jql = url.searchParams.get('jql') ?? '';
				const startAt = Number(url.searchParams.get('startAt') ?? 0);
				searches.push({
					site: serverDomain,
					jql: jql,
					cursor: url.searchParams.get('startAt'),
					maxResults: url.searchParams.get('maxResults'),
				});
				const all = projects
					.filter(p => jql.includes(`project = "${p.id}"`))
					.map(p => rawIssue(baseUrl, `${p.key}-1`, p.id));
				const issues = all.slice(startAt, startAt + 1);
				return Promise.resolve(
					jsonResponse({ startAt: startAt, maxResults: 1, total: all.length, issues: issues }),
				);
			}
		}
		return Promise.resolve(jsonResponse({ errorMessages: [`unexpected ${url.pathname}`] }, 404));
	};

	const manager = createIntegrationManager(runtime);
	const integration = (await manager.get(IssuesSelfManagedHostIntegrationId.JiraServer, serverDomain))!;
	withSession(integration, {
		id: 'primary',
		accessToken: 'tok',
		account: { id: 'primary', label: 'primary' },
		scopes: [],
		cloud: true,
		type: 'pat',
		domain: serverDomain,
	});
	return { manager: manager, searches: searches };
}

suite('IntegrationManager.searchIssuesPage on Jira', () => {
	test('declares the same capability for Cloud and Data Center', () => {
		const manager = createIntegrationManager(createFakeRuntime());
		try {
			const cloud = manager.getSupportedFilters(IssuesCloudHostIntegrationId.Jira).issueSearch;
			assert.deepEqual(cloud.relationships, ['assigned']);
			assert.equal(cloud.text, true);
			assert.equal(cloud.states, true);
			assert.equal(cloud.labels || cloud.milestone || cloud.updatedAfter || cloud.createdAfter, false);
			assert.ok(cloud.sorts.includes('updated:desc'));
			assert.deepEqual(
				manager.getSupportedFilters(IssuesSelfManagedHostIntegrationId.JiraServer).issueSearch,
				cloud,
			);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: an unscoped text search walks every site through one cursor, with no user clause', async () => {
		const { manager, searches } = await connectCloud(createFakeRuntime());
		try {
			const read = (cursor?: string) =>
				manager.searchIssuesPage({
					providerId: IssuesCloudHostIntegrationId.Jira,
					criteria: { text: 'login bug' },
					itemsPerPage: 25,
					cursor: cursor,
				});

			const keys: string[] = [];
			let page = await read();
			const pages = [page];
			while (page.hasMore) {
				assert.ok(page.cursor != null);
				page = await read(page.cursor);
				pages.push(page);
			}
			for (const p of pages) {
				assert.notEqual(p.fetchFailed, true, JSON.stringify(p.warnings));
				keys.push(...p.items.map(i => i.id));
			}

			assert.deepEqual(keys, ['OPS-1', 'WEB-1', 'OPS-2', 'WEB-2', 'APP-1']);
			assert.deepEqual(
				searches.map(s => [s.site, s.cursor]),
				[
					['site-1', null],
					['site-1', 'tok-2'],
					['site-2', null],
				],
			);
			for (const search of searches) {
				assert.match(search.jql, /text ~ "login bug"/);
				assert.match(search.jql, /statusCategory != Done/);
				assert.doesNotMatch(search.jql, /assignee|creator|comment ~/, 'a text search implies no relationship');
				assert.equal(search.maxResults, '25');
			}
			assert.match(searches[0].jql, /\(project = "OPS" OR project = "WEB"\)/);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: repos select a site and project by key, and an exact key also matches by key', async () => {
		const { manager, searches, discoveries } = await connectCloud(createFakeRuntime(), 'site-1');
		try {
			const page = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				repos: [{ namespace: 'site-2', name: 'APP' }],
				criteria: { text: 'APP-1', state: 'all' },
			});

			assert.notEqual(page.fetchFailed, true, JSON.stringify(page.warnings));
			assert.deepEqual(
				page.items.map(i => i.id),
				['APP-1'],
			);
			assert.equal(page.hasMore, false);
			assert.deepEqual([...discoveries], ['site-2']);
			assert.equal(searches.length, 1);
			assert.equal(searches[0].site, 'site-2');
			assert.match(searches[0].jql, /project = "APP"/);
			assert.match(searches[0].jql, /\(key = "APP-1" OR text ~ "APP\\\\-1"\)/);
			assert.doesNotMatch(searches[0].jql, /statusCategory/, 'state all sends no status clause');
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: org narrows to one site, and `assigned` scopes each site by its own account id', async () => {
		const { manager, searches, discoveries } = await connectCloud(createFakeRuntime(), 'site-1');
		try {
			const page = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				org: 'site-2',
				criteria: { relationships: ['assigned'], text: 'crash', state: 'closed' },
			});

			assert.notEqual(page.fetchFailed, true, JSON.stringify(page.warnings));
			assert.deepEqual([...discoveries], ['site-2']);
			assert.equal(searches.length, 1);
			assert.equal(searches[0].site, 'site-2');
			assert.match(searches[0].jql, /assignee in \("me-site-2"\)/);
			assert.match(searches[0].jql, /statusCategory = Done/);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: a site or project absent from this account contributes an empty page without JQL', async () => {
		const { manager, searches, discoveries } = await connectCloud(createFakeRuntime());
		try {
			const options = { providerId: IssuesCloudHostIntegrationId.Jira, criteria: { text: 'login' } } as const;
			const missingSite = await manager.searchIssuesPage({ ...options, org: 'other-site' });
			assert.equal(discoveries.size, 0);
			const missingProject = await manager.searchIssuesPage({
				...options,
				repos: [{ namespace: 'site-1', name: 'NOPE' }],
			});
			assert.deepEqual([...discoveries], ['site-1']);
			for (const result of [missingSite, missingProject]) {
				assert.deepEqual(result.items, []);
				assert.deepEqual(result.warnings, []);
				assert.notEqual(result.fetchFailed, true);
				assert.equal(result.hasMore, false);
			}
			assert.equal(searches.length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: explicit projects search only the visible subset', async () => {
		const { manager, searches } = await connectCloud(createFakeRuntime());
		try {
			const result = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { text: 'login' },
				repos: [
					{ namespace: 'other-site', name: 'OPS' },
					{ namespace: 'site-1', name: 'NOPE' },
					{ namespace: 'site-1', name: 'WEB' },
				],
			});
			assert.deepEqual(
				result.items.map(item => item.id),
				['WEB-1'],
			);
			assert.deepEqual(result.warnings, []);
			assert.equal(searches.length, 1);
			assert.doesNotMatch(searches[0].jql, /OPS|NOPE/);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: failed project discovery remains a failure for an explicit project', async () => {
		const { manager, searches } = await connectCloud(createFakeRuntime(), 'site-1');
		try {
			const result = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				repos: [{ namespace: 'site-1', name: 'OPS' }],
				criteria: { text: 'login' },
			});
			assert.equal(result.fetchFailed, true);
			assert.ok(result.warnings.length > 0);
			assert.equal(searches.length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: contradictory scopes and unsupported criteria are refused without a search', async () => {
		const { manager, searches } = await connectCloud(createFakeRuntime());
		try {
			const mismatch = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				org: 'site-1',
				repos: [{ namespace: 'other-site', name: 'OPS' }],
				criteria: { text: 'x' },
			});
			assert.equal(mismatch.fetchFailed, true);
			assert.match(mismatch.warnings[0].message, /other-site.*not in.*site-1/);

			const labels = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { text: 'x', labels: ['bug'] },
			});
			assert.equal(labels.fetchFailed, true);
			assert.match(labels.warnings[0].message, /labels/);

			const authored = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { relationships: ['authored'] },
			});
			assert.equal(authored.fetchFailed, true);
			assert.match(authored.warnings[0].message, /relationships:authored/);

			assert.equal(searches.length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: continuation reports a site still missing from project discovery', async () => {
		const { manager } = await connectCloud(createFakeRuntime(), 'site-2');
		try {
			const options = { providerId: IssuesCloudHostIntegrationId.Jira, criteria: { text: 'login' } } as const;
			const first = await manager.searchIssuesPage(options);
			assert.ok(first.cursor);
			assert.equal(first.fetchFailed, true);
			const next = await manager.searchIssuesPage({ ...options, cursor: first.cursor });
			assert.deepEqual(
				next.items.map(issue => issue.id),
				['OPS-2', 'WEB-2'],
			);
			assert.equal(next.fetchFailed, true);
			assert.deepEqual(next.warnings, first.warnings);
		} finally {
			manager.dispose();
		}
	});

	for (const endpoint of ['myself', 'search/jql']) {
		test(`Cloud: a scoped ${endpoint} refusal preserves the next site's matches`, async () => {
			let probes = 0;
			const { manager } = await connectCloud(createFakeRuntime(), undefined, path => {
				if (path.endsWith('/accessible-resources')) {
					probes++;
				}
				if (path === `/ex/jira/site-1/rest/api/2/${endpoint}`) {
					return jsonResponse({ message: 'forbidden' }, 403);
				}
				return undefined;
			});
			try {
				const result = await manager.searchIssuesPage({
					providerId: IssuesCloudHostIntegrationId.Jira,
					criteria: { relationships: ['assigned'] },
				});
				assert.deepEqual(
					result.items.map(item => item.id),
					['APP-1'],
				);
				assert.equal(result.fetchFailed, true);
				assert.equal(result.hasMore, false);
				assert.deepEqual(
					result.warnings.map(w => [w.kind, w.scope?.resourceId]),
					[['auth', 'site-1']],
				);
				assert.equal(probes, 2);
			} finally {
				manager.dispose();
			}
		});
	}

	test('Cloud: a missing OAuth scope warns for the connection and keeps readable matches', async () => {
		let probes = 0;
		const { manager } = await connectCloud(createFakeRuntime(), undefined, path => {
			if (path.endsWith('/accessible-resources')) {
				probes++;
			}
			if (path === '/ex/jira/site-1/rest/api/2/search/jql') {
				return jsonResponse({ code: 401, message: 'Unauthorized; scope does not match' }, 401);
			}
			return undefined;
		});
		try {
			const result = await manager.searchIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
			assert.deepEqual(
				result.items.map(item => item.id),
				['APP-1'],
			);
			assert.equal(result.fetchFailed, true);
			assert.deepEqual(
				result.warnings.map(w => [w.kind, w.scope]),
				[['auth', undefined]],
			);
			assert.equal(probes, 1);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: a revoked credential fails the whole search when the confirmation probe rejects it', async () => {
		let probes = 0;
		const { manager } = await connectCloud(createFakeRuntime(), undefined, path => {
			if (path.endsWith('/accessible-resources')) {
				probes++;
				if (probes > 1) return jsonResponse({ message: 'revoked' }, 401);
			}
			if (path === '/ex/jira/site-1/rest/api/2/search/jql') return jsonResponse({ message: 'forbidden' }, 403);
			return undefined;
		});
		try {
			const result = await manager.searchIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
			assert.deepEqual(result.items, []);
			assert.equal(result.fetchFailed, true);
			assert.deepEqual(
				result.warnings.map(w => [w.kind, w.scope]),
				[['auth', undefined]],
			);
			assert.equal(probes, 2);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: when every segment rejects, search surfaces the original connection error', async () => {
		const { manager } = await connectCloud(createFakeRuntime(), undefined, path =>
			path.endsWith('/search/jql') ? jsonResponse({ message: 'revoked' }, 401) : undefined,
		);
		try {
			const result = await manager.searchIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira });
			assert.equal(result.fetchFailed, true);
			assert.deepEqual(result.items, []);
			assert.deepEqual(
				result.warnings.map(w => [w.kind, w.scope]),
				[['auth', undefined]],
			);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: cursors require the same connection and integer page and segment positions', async () => {
		const runtime = createFakeRuntime();
		const providerId = IssuesCloudHostIntegrationId.Jira;
		const configured = new ConfiguredIntegrationService(runtime);
		for (const id of ['one', 'two']) {
			await configured.storeSession(providerId, {
				id: id,
				accessToken: `token-${id}`,
				account: { id: 'me', label: 'me' },
				scopes: [],
				cloud: true,
				type: 'oauth',
				domain: 'atlassian.net',
			});
		}
		configured.dispose();

		const { manager, searches } = await connectCloud(runtime);
		try {
			const read = (connectionId: string, cursor?: string) =>
				manager.searchIssuesPage({
					providerId: providerId,
					connectionId: connectionId,
					cursor: cursor,
					criteria: { text: 'login' },
				});
			const first = await read('one');
			assert.ok(first.cursor, JSON.stringify(first.warnings));
			const parsed = JSON.parse(first.cursor) as Record<string, unknown>;
			const replay = await read('two', first.cursor);
			assert.equal(replay.fetchFailed, true);
			assert.match(replay.warnings[0].message, /cursor/);
			for (const patch of [{ s: -1 }, { s: 0.5 }, { p: 0 }, { p: 1.5 }]) {
				const result = await read('one', JSON.stringify({ ...parsed, ...patch }));
				assert.equal(result.fetchFailed, true);
				assert.match(result.warnings[0].message, /cursor/);
			}
			assert.equal(searches.length, 1);
			assert.deepEqual(
				(await read('one', first.cursor)).items.map(item => item.id),
				['OPS-2', 'WEB-2'],
			);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: recovered discovery of an empty site clears the discovery warning', async () => {
		let recovered = false;
		const { manager } = await connectCloud(createFakeRuntime(), undefined, path => {
			if (path !== '/ex/jira/site-2/rest/api/2/project/search') return undefined;
			return recovered
				? jsonResponse({ startAt: 0, isLast: true, values: [] })
				: jsonResponse({ message: 'forbidden' }, 403);
		});
		try {
			const read = (cursor?: string) =>
				manager.searchIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira, cursor: cursor });
			const first = await read();
			assert.ok(first.cursor);
			assert.equal(first.fetchFailed, true);
			recovered = true;
			const last = await read(first.cursor);
			assert.deepEqual(
				last.items.map(item => item.id),
				['OPS-2', 'WEB-2'],
			);
			assert.deepEqual(last.warnings, []);
			assert.notEqual(last.fetchFailed, true);
			assert.notEqual(last.page.truncated, true);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: a skipped middle site remains visible as a failure through the terminal page', async () => {
		let failedRequests = 0;
		const { manager } = await connectCloud(createFakeRuntime(), undefined, (path, url) => {
			if (path.endsWith('/accessible-resources')) {
				return jsonResponse(
					[sites[1], { ...sites[0], id: 'middle' }, sites[0]].map(site => ({ ...site, scopes: [] })),
				);
			}
			if (path === '/ex/jira/middle/rest/api/2/project/search') {
				return jsonResponse({
					startAt: 0,
					isLast: true,
					total: 1,
					values: url.searchParams.has('startAt') ? [] : [{ id: '301', key: 'MID', name: 'Middle' }],
				});
			}
			if (path === '/ex/jira/middle/rest/api/2/field') return jsonResponse([]);

			if (path === '/ex/jira/middle/rest/api/2/search/jql') {
				failedRequests++;
				return jsonResponse({ message: 'private refusal detail' }, 403);
			}
			return undefined;
		});
		try {
			const read = (cursor?: string) =>
				manager.searchIssuesPage({ providerId: IssuesCloudHostIntegrationId.Jira, cursor: cursor });
			const first = await read();
			assert.deepEqual(
				first.items.map(item => item.id),
				['APP-1'],
			);
			assert.deepEqual(first.warnings, []);
			assert.ok(first.cursor);
			const partial = await read(first.cursor);
			assert.deepEqual(
				partial.items.map(item => item.id),
				['OPS-1', 'WEB-1'],
			);
			assert.equal(partial.fetchFailed, true);
			assert.equal(partial.warnings[0].scope?.resourceId, 'middle');
			assert.ok(partial.cursor);
			assert.doesNotMatch(partial.cursor, /private refusal detail|middle/);
			const last = await read(partial.cursor);
			assert.deepEqual(
				last.items.map(item => item.id),
				['OPS-2', 'WEB-2'],
			);
			assert.equal(last.hasMore, false);
			assert.equal(last.fetchFailed, true);
			assert.equal(last.page.truncated, true);
			assert.deepEqual(
				last.warnings.map(w => w.kind),
				['other'],
			);
			assert.equal(failedRequests, 1);
		} finally {
			manager.dispose();
		}
	});

	test('Cloud: a stored connection may refresh its token but replacing its account invalidates the cursor', async () => {
		const runtime = createFakeRuntime();
		const providerId = IssuesCloudHostIntegrationId.Jira;
		const configured = new ConfiguredIntegrationService(runtime);
		const store = (accountId: string, token: string) =>
			configured.storeSession(providerId, {
				id: 'one',
				accessToken: token,
				account: { id: accountId, label: 'Me' },
				scopes: [],
				cloud: true,
				type: 'oauth',
				domain: 'atlassian.net',
			});
		await store('original', 'token-1');
		const { manager, searches } = await connectCloud(runtime);
		try {
			const read = (cursor?: string) =>
				manager.searchIssuesPage({ providerId: providerId, connectionId: 'one', cursor: cursor });
			const first = await read();
			assert.ok(first.cursor);
			await store('original', 'token-2');
			const refreshed = await read(first.cursor);
			assert.deepEqual(
				refreshed.items.map(item => item.id),
				['OPS-2', 'WEB-2'],
			);
			assert.deepEqual(refreshed.warnings, []);
			await store('replacement', 'token-2');
			const replaced = await read(first.cursor);
			assert.equal(replaced.fetchFailed, true);
			assert.match(replaced.warnings[0].message, /cursor/);
			assert.equal(searches.length, 2);
		} finally {
			manager.dispose();
			configured.dispose();
		}
	});

	test('Cloud: a cursor from another search is refused rather than resumed', async () => {
		const { manager } = await connectCloud(createFakeRuntime());
		try {
			const first = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { text: 'one' },
			});
			assert.ok(first.cursor != null);

			const other = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { text: 'two' },
				cursor: first.cursor,
			});
			assert.equal(other.fetchFailed, true);
			assert.match(other.warnings[0].message, /cursor/);
		} finally {
			manager.dispose();
		}
	});

	test('Data Center: searches the instance projects by id and pages by offset', async () => {
		const { manager, searches } = await connectServer(createFakeRuntime());
		try {
			const read = (cursor?: string) =>
				manager.searchIssuesPage({
					providerId: IssuesSelfManagedHostIntegrationId.JiraServer,
					domain: serverDomain,
					criteria: { relationships: ['assigned'], text: 'OPS-1' },
					cursor: cursor,
				});

			const first = await read();
			assert.notEqual(first.fetchFailed, true, JSON.stringify(first.warnings));
			assert.deepEqual(
				first.items.map(i => i.id),
				['OPS-1'],
			);
			assert.equal(first.hasMore, true);
			const second = await read(first.cursor);
			assert.deepEqual(
				second.items.map(i => i.id),
				['WEB-1'],
			);
			assert.equal(second.hasMore, false);

			assert.deepEqual(
				searches.map(s => s.cursor),
				[null, '1'],
			);
			for (const search of searches) {
				assert.match(search.jql, /\(project = "101" OR project = "102"\)/);
				assert.match(search.jql, /assignee in \("me"\)/);
				assert.match(search.jql, /\(key = "OPS-1" OR text ~ "OPS\\\\-1"\)/);
			}
		} finally {
			manager.dispose();
		}
	});

	test('Data Center: repos name the instance and a project key', async () => {
		const { manager, searches } = await connectServer(createFakeRuntime());
		try {
			const page = await manager.searchIssuesPage({
				providerId: IssuesSelfManagedHostIntegrationId.JiraServer,
				domain: serverDomain,
				repos: [{ namespace: serverDomain, name: 'WEB' }],
				criteria: { text: 'web' },
			});
			assert.notEqual(page.fetchFailed, true, JSON.stringify(page.warnings));
			assert.equal(searches.length, 1);
			assert.match(searches[0].jql, /project = "102"/);
			assert.doesNotMatch(searches[0].jql, /project = "101"/);
		} finally {
			manager.dispose();
		}
	});
});
