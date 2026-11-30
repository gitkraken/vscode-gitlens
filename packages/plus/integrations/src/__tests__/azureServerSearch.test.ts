import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { PullRequestShape } from '@gitlens/git/models/pullRequest.js';
import type { GitRemote } from '@gitlens/git/models/remote.js';
import { toCloudIntegrationType } from '../authentication/models.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationManager } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createIntegrationService } from '../integrationService.js';
import type { PullRequestSearchCriteria } from '../providerFilters.js';
import { PullRequestFilter } from '../providerFilters.js';
import { azureRestDiscoveryResponse } from '../providers/azure/__tests__/fixtures.js';
import { createFakeRuntime } from './fakeRuntime.js';

const id = GitSelfManagedHostIntegrationId.AzureDevOpsServer;

interface FakeWorkItem {
	id: number;
	project: string;
	title: string;
	createdBy?: string;
	assignedTo?: string;
}

interface FakePullRequest {
	id: number;
	project: string;
	repository: string;
	title: string;
	created: string;
	closed?: string;
	status?: 'active' | 'completed' | 'abandoned';
	creator?: string;
	reviewers?: string[];
	isDraft?: boolean;
}

interface FakeCollection {
	name: string;
	projects: string[];
	workItems: FakeWorkItem[];
	pullRequests: FakePullRequest[];
	/**
	 * Its groups (teams and security groups), each an identity a pull request can list as a reviewer, with its direct
	 * members: users, or the ids of groups nested in it.
	 */
	groups?: { id: string; members: string[] }[];
	/** The category its process maps every work item state to; `InProgress` when omitted. */
	stateCategory?: string;
	stateCategoryByProject?: Record<string, string>;
	failStates?: boolean;
}

interface Request {
	url: URL;
	method: string;
	token: string;
	body: string | undefined;
}

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), { status: status, headers: { 'content-type': 'application/json' } });
}

function user(name: string) {
	return { id: name, displayName: name, uniqueName: `${name}@example.com`, imageUrl: '', url: '' };
}

/**
 * An Azure DevOps Server installation below `installation`, answering the REST routes the search reads. Collections
 * are matched case-sensitively on purpose, so a request that re-spelled a name would fail visibly.
 */
function createServer(options: {
	/** The server root: requests below any other path are refused. */
	installation: string;
	/** The address the connection is configured with, when it differs from the root (e.g. it names a collection). */
	connectionUrl?: string;
	collections: FakeCollection[];
	accounts?: { tokenId: string; token: string; baseUrl: string; secondary?: boolean }[];
	failWiqlFor?: RegExp;
	failProjectFor?: string;
	/** Refuses the first work item page read, as a transient outage would. */
	failFirstWiql?: boolean;
	/** Pads every collection-wide WIQL answer to this many matches, to exercise the result ceiling. */
	wiqlMatches?: number;
	/** Refuses a WIQL match set past 20,000 even when `$top` bounds it, as a stricter server might. */
	wiqlLimitIgnoresTop?: boolean;
	/** Reports a collection's relative directory below the installation's own virtual directory (e.g. `tfs/`). */
	relativeDirectoryPrefix?: string;
	/** Refuses the collection's identity reads with this status. */
	failGroups?: number;
	/** The id the user has in each collection, by name; the token's user name (`me`) when omitted. */
	identities?: Record<string, string>;
	/** Refuses the current user's connection data below these collections, as a transient outage would. */
	failIdentityFor?: string[];
	/** The status `failIdentityFor` refuses with: 500 when omitted. */
	failIdentityStatus?: number;
	/** Refuses the current user's server-level connection data, as a transient outage would. */
	failServerIdentity?: boolean;
	/**
	 * The one collection the token is limited to ("Organization" in the token dialog): the server refuses it, 401,
	 * at the server level and below every other collection.
	 */
	tokenCollection?: string;
}) {
	const runtime = createFakeRuntime();
	const requests: Request[] = [];
	const refused: string[] = [];
	let failedWiql = false;
	const accounts = options.accounts ?? [
		{ tokenId: 'connection', token: 'me-token', baseUrl: options.connectionUrl ?? options.installation },
	];
	const [primary, ...secondaries] = accounts;
	const descriptor = (a: (typeof accounts)[number]) => ({
		tokenId: a.tokenId,
		provider: toCloudIntegrationType[id],
		type: 'pat',
		domain: a.baseUrl,
	});
	runtime.account.getAccount = async () => ({ id: 'me' });
	runtime.account.fetchGkApi = async path => {
		if (path === 'v1/provider-tokens') {
			return json({ data: [{ ...descriptor(primary), secondaries: secondaries.map(descriptor) }] });
		}

		const account = accounts.find(a => path.endsWith(`/${a.tokenId}`)) ?? primary;
		return json({
			data: { ...descriptor(account), accessToken: account.token, expiresIn: 3600, scopes: '' },
		});
	};

	runtime.http.fetch = async (input, init) => {
		const discovery = azureRestDiscoveryResponse(input);
		if (discovery != null) return discovery;

		const url = new URL(input);
		const authorization = new Headers(init?.headers).get('authorization') ?? '';
		const basic = authorization.toLowerCase().startsWith('basic ');
		const token = basic
			? Buffer.from(authorization.slice(6), 'base64')
					.toString()
					.replace(/^[^:]*:/, '')
			: authorization;
		const body = typeof init?.body === 'string' ? init.body : undefined;
		requests.push({ url: url, method: init?.method ?? 'GET', token: token, body: body });
		// As measured against Azure DevOps Server 2020: a PAT is only accepted as a Basic credential.
		if (!basic) return json({ message: 'TF400813: not authorized' }, 401);

		const me = token.replace(/-token$/, '');

		const installationPath = new URL(options.installation).pathname.replace(/\/$/, '');
		if (!url.pathname.startsWith(`${installationPath}/`)) return json({ message: 'wrong installation' }, 404);

		const segments = url.pathname
			.slice(installationPath.length + 1)
			.split('/')
			.map(decodeURIComponent);
		if (options.tokenCollection != null && segments[0] !== options.tokenCollection) {
			refused.push(`${init?.method ?? 'GET'} ${decodeURIComponent(url.pathname)}`);
			return json({ message: 'TF400813: The user is not authorized to access this resource.' }, 401);
		}

		// Server-level routes, which Azure also answers below a collection. Like Azure DevOps Server, the same person
		// has one identity id at the server level and another in each collection, and only the collection's matches
		// the creator/reviewer filters — the id stored on pull requests and work items there.
		const serverRoute = (segments[0] === '_apis' ? segments : segments.slice(1)).join('/');
		if (serverRoute.toLowerCase() === '_apis/connectiondata') {
			const atServer = segments[0] === '_apis';
			if (atServer) {
				if (options.failServerIdentity) return json({ message: 'boom' }, 500);
			} else if (options.failIdentityFor?.includes(segments[0])) {
				return json({ message: 'boom' }, options.failIdentityStatus ?? 500);
			}

			const id = atServer ? `server-${me}` : (options.identities?.[segments[0]] ?? me);
			return json({
				authenticatedUser: { id: id, providerDisplayName: me, properties: { Account: { $value: me } } },
				authorizedUser: { id: id, providerDisplayName: me, properties: { Account: { $value: me } } },
				// Below a collection the data describes it: its id, and its path segment as the relative directory.
				instanceId: atServer ? 'server-id' : `${segments[0]}-id`,
				webApplicationRelativeDirectory: atServer
					? null
					: `${options.relativeDirectoryPrefix ?? ''}${encodeURIComponent(segments[0])}/`,
			});
		}
		// Only the server level lists the collections: Azure DevOps Server answers the route below a collection with
		// a 404 page, as measured against Azure DevOps Server 2020.
		if (serverRoute === '_apis/projectCollections') {
			if (segments[0] !== '_apis') return json({ message: 'Page not found.' }, 404);

			return json({ value: options.collections.map(c => ({ id: `${c.name}-id`, name: c.name, url: '' })) });
		}

		const collection = options.collections.find(c => c.name === segments[0]);
		if (collection == null) return json({ message: 'unknown collection' }, 404);

		const route = segments.slice(1).join('/');
		if (route === '_apis/identities') {
			if (options.failGroups != null) return json({ message: 'identities refused' }, options.failGroups);

			assert.equal(url.searchParams.get('queryMembership'), 'Expanded', 'membership is read transitively');
			const user = url.searchParams.get('identityIds');
			// Expanded: every group the user reaches, directly or through the groups nested in it.
			const memberOf = new Set<string>();
			const reach = (member: string) => {
				for (const g of collection.groups ?? []) {
					if (g.members.includes(member) && !memberOf.has(g.id)) {
						memberOf.add(g.id);
						reach(g.id);
					}
				}
			};
			reach(user!);
			return json({ value: [{ id: user, memberOf: Array.from(memberOf, g => `desc;${g}`) }] });
		}
		if (route === '_apis/identitybatch') {
			assert.equal(init?.method, 'POST');
			const { descriptors } = JSON.parse(body!) as { descriptors: string[] };
			return json({ value: descriptors.map(d => ({ id: d.replace(/^desc;/, '') })) });
		}
		if (route === '_apis/projects') {
			if (options.failProjectFor === collection.name) return json({ message: 'boom' }, 500);

			return json({ value: collection.projects.map(p => ({ id: `${p}-id`, name: p })) });
		}
		if (route === '_apis/wit/wiql') {
			const query = (JSON.parse(body!) as { query: string }).query;
			if (options.failWiqlFor?.test(query)) return json({ message: 'TF51005: bad field' }, 400);
			if (options.failFirstWiql && !failedWiql) {
				failedWiql = true;
				return json({ message: 'boom' }, 500);
			}

			assert.equal(url.searchParams.get('timePrecision'), 'true', 'dates are sent as instants');

			const top = Number(url.searchParams.get('$top') ?? Infinity);
			if (options.wiqlMatches != null) {
				// Azure documents 20,000 as its query result limit; this fake refuses past it unless `$top` bounds
				// the answer (Azure DevOps Server 2020 honors `$top` there).
				if (options.wiqlMatches > 20000 && (options.wiqlLimitIgnoresTop || top > 20000 + 1)) {
					return json({ message: 'VS402337' }, 400);
				}

				const ids = Array.from({ length: Math.min(options.wiqlMatches, top) }, (_, i) => 100000 - i);
				return json({ workItems: ids.map(i => ({ id: i })) });
			}

			const matched = collection.workItems
				.filter(w => matchesWiql(w, query, me))
				.sort((a, b) => b.id - a.id)
				.slice(0, top);
			return json({ workItems: matched.map(w => ({ id: w.id })) });
		}
		if (route === '_apis/wit/workitemsbatch') {
			const ids = (JSON.parse(body!) as { ids: number[] }).ids;
			return json({
				value: ids.map(i => {
					const w = collection.workItems.find(x => x.id === i) ?? {
						id: i,
						project: collection.projects[0],
						title: `Padded ${i}`,
					};
					return {
						id: w.id,
						rev: 1,
						url: '',
						_links: {
							html: { href: `${options.installation}/${collection.name}/_workitems/edit/${w.id}` },
						},
						fields: {
							'System.TeamProject': w.project,
							'System.WorkItemType': 'Task',
							'System.State': 'Active',
							'System.Title': w.title,
							'System.CreatedDate': '2026-01-01T00:00:00Z',
							'System.ChangedDate': '2026-01-02T00:00:00Z',
							'System.CreatedBy': user(w.createdBy ?? 'someone'),
							...(w.assignedTo != null ? { 'System.AssignedTo': user(w.assignedTo) } : {}),
						},
					};
				}),
			});
		}
		if (/^[^/]+\/_apis\/wit\/workItemTypes$/.test(route)) {
			return json({ value: [{ name: 'Task' }] });
		}
		if (/^[^/]+\/_apis\/wit\/workItemTypes\/[^/]+\/states$/.test(route)) {
			if (collection.failStates) return json({ message: 'Unavailable' }, 503);

			// Azure DevOps Server 2020 serves the states endpoint only as a preview.
			assert.equal(url.searchParams.get('api-version'), '6.0-preview.1');
			return json({
				value: [
					{
						name: 'Active',
						color: '',
						category:
							collection.stateCategoryByProject?.[segments[1]] ??
							collection.stateCategory ??
							'InProgress',
					},
				],
				count: 1,
			});
		}

		const repositories = /^([^/]+)\/_apis\/git\/repositories$/i.exec(route);
		if (repositories != null) {
			const [, project] = repositories;
			const names = [
				...new Set(collection.pullRequests.filter(p => p.project === project).map(p => p.repository)),
			];
			return json({
				value: names.map(name => ({
					id: `${project}-${name}-id`,
					name: name,
					project: { id: `${project}-id`, name: project },
					remoteUrl: `${options.installation}/${collection.name}/${project}/_git/${name}`,
					webUrl: `${options.installation}/${collection.name}/${project}/_git/${name}`,
				})),
			});
		}

		const pull = /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/pullRequests\/(\d+)$/i.exec(route);
		if (pull != null) {
			const [, project, repository, number] = pull;
			const p = collection.pullRequests.find(
				x => x.project === project && x.repository === repository && x.id === Number(number),
			);
			if (p == null) return json({ message: 'TF401180: not found' }, 404);

			return json(toAzurePullRequest(options.installation, collection, p));
		}

		const pulls = /^([^/]+)\/_apis\/git\/(?:repositories\/([^/]+)\/)?pullRequests$/i.exec(route);
		if (pulls != null) {
			const [, project, repository] = pulls;
			const status = url.searchParams.get('searchCriteria.status') ?? 'active';
			const creator = url.searchParams.get('searchCriteria.creatorId');
			const reviewer = url.searchParams.get('searchCriteria.reviewerId');
			const top = Number(url.searchParams.get('$top') ?? 100);
			const skip = Number(url.searchParams.get('$skip') ?? 0);
			const matched = collection.pullRequests.filter(
				p =>
					p.project === project &&
					(repository == null || p.repository === repository) &&
					(status === 'all' || (p.status ?? 'active') === status) &&
					(creator == null || (p.creator ?? 'someone') === creator) &&
					(reviewer == null || (p.reviewers ?? []).includes(reviewer)),
			);
			return json({
				value: matched
					.slice(skip, skip + top)
					.map(p => toAzurePullRequest(options.installation, collection, p)),
			});
		}

		return json({ message: `unhandled ${route}` }, 404);
	};

	return {
		runtime: runtime,
		requests: requests,
		refused: refused,
		createManager: () => createIntegrationManager(runtime),
	};
}

/** Evaluates the handful of WIQL clauses the search emits against a fake work item. */
function matchesWiql(w: FakeWorkItem, query: string, me: string): boolean {
	const projects = /\[System\.TeamProject\] IN \(([^)]*)\)/.exec(query)?.[1];
	if (projects != null) {
		const names = Array.from(projects.matchAll(/'((?:[^']|'')*)'/g), m => m[1].replace(/''/g, "'"));
		if (!names.includes(w.project)) return false;
	}

	if (query.includes('[System.Id] = 0')) return false;
	if (query.includes("[Microsoft.VSTS.Common.ClosedDate] <> ''")) return false;

	const stateClauses = [
		...query.matchAll(
			/\[System.TeamProject\] = '((?:''|[^'])*)' AND \[System.WorkItemType\] = '((?:''|[^'])*)' AND \[System.State\] IN \(([^)]*)\)/g,
		),
	];
	if (
		stateClauses.length &&
		!stateClauses.some(
			([, project, type, states]) =>
				project.replaceAll("''", "'") === w.project &&
				type.replaceAll("''", "'") === 'Task' &&
				[...states.matchAll(/'((?:''|[^'])*)'/g)].some(([, state]) => state.replaceAll("''", "'") === 'Active'),
		)
	) {
		return false;
	}

	const relationships = /AND \((\[System\.(?:CreatedBy|AssignedTo)\][^)]*)\)/.exec(query)?.[1];
	if (relationships != null) {
		const matches = relationships.split(' OR ').some(clause => {
			if (clause === '[System.CreatedBy] = @Me') return w.createdBy === me;
			if (clause === '[System.AssignedTo] = @Me') return w.assignedTo === me;
			if (clause === "[System.AssignedTo] <> ''") return w.assignedTo != null;
			if (clause === "[System.AssignedTo] = ''") return w.assignedTo == null;
			throw new Error(`unexpected clause ${clause}`);
		});
		if (!matches) return false;
	}

	const text = /\[System\.Title\] Contains '((?:[^']|'')*)'/.exec(query)?.[1];
	return text == null || w.title.includes(text.replace(/''/g, "'"));
}

function toAzurePullRequest(installation: string, collection: FakeCollection, p: FakePullRequest) {
	const repositoryId = `${p.project}-${p.repository}-id`;
	return {
		pullRequestId: p.id,
		codeReviewId: p.id,
		status: p.status ?? 'active',
		title: p.title,
		description: '',
		isDraft: p.isDraft ?? false,
		creationDate: p.created,
		closedDate: p.closed,
		createdBy: user(p.creator ?? 'someone'),
		reviewers: (p.reviewers ?? []).map(r => ({ ...user(r), vote: 0 })),
		sourceRefName: 'refs/heads/feature',
		targetRefName: 'refs/heads/main',
		mergeStatus: 'succeeded',
		lastMergeSourceCommit: { commitId: 'a' },
		lastMergeTargetCommit: { commitId: 'b' },
		repository: {
			id: repositoryId,
			name: p.repository,
			project: { id: `${p.project}-id`, name: p.project },
		},
		url: `${installation}/${collection.name}/${p.project}-id/_apis/git/repositories/${repositoryId}/pullRequests/${p.id}`,
	};
}

/** A provider-shaped pull request, as the SDK hands it back, for tests that stub the SDK read itself. */
function fakeProviderPullRequest(n: number) {
	return {
		id: String(n),
		number: n,
		title: `PR ${n}`,
		description: null,
		url: `https://server.test/tfs/Default%20Collection/Web/_git/site/pullrequest/${n}`,
		state: 'OPEN',
		isDraft: false,
		isCrossRepository: false,
		createdDate: new Date('2026-01-01T00:00:00Z'),
		updatedDate: new Date('2026-01-01T00:00:00Z'),
		closedDate: null,
		mergedDate: null,
		author: null,
		assignees: [],
		reviews: [],
		repository: { id: 'Web-site-id', name: 'site', project: 'Web', owner: { login: 'Default Collection' } },
		headRepository: null,
		baseRef: null,
		headRef: null,
		commentCount: null,
		upvoteCount: null,
	};
}

async function withManager(
	server: ReturnType<typeof createServer>,
	fn: (
		manager: IntegrationManager,
		target: { providerId: typeof id; connectionId: string; domain: string | undefined },
	) => Promise<void>,
): Promise<void> {
	const manager = server.createManager();
	try {
		await manager.refreshConnections();
		const [connection] = manager.getConfigured(id);
		await fn(manager, { providerId: id, connectionId: connection.id, domain: connection.domain });
	} finally {
		manager.dispose();
	}
}

const collection: FakeCollection = {
	name: 'Default Collection',
	projects: ['Payments & Billing', 'Web'],
	workItems: [
		{ id: 1, project: 'Payments & Billing', title: 'Mine', createdBy: 'me', assignedTo: 'me' },
		{ id: 2, project: 'Payments & Billing', title: 'Assigned', assignedTo: 'me' },
		{ id: 3, project: 'Web', title: 'Authored', createdBy: 'me', assignedTo: 'someone' },
		{ id: 4, project: 'Web', title: 'Other' },
		{ id: 5, project: 'Web', title: 'Unassigned bug' },
	],
	pullRequests: [
		{ id: 1, project: 'Web', repository: 'site', title: 'Old', created: '2026-01-01T00:00:00Z', creator: 'me' },
		{
			id: 2,
			project: 'Web',
			repository: 'site',
			title: 'Draft fix',
			created: '2026-01-03T00:00:00Z',
			reviewers: ['me'],
			isDraft: true,
		},
		{
			id: 3,
			project: 'Web',
			repository: 'api',
			title: 'Both',
			created: '2026-01-02T00:00:00Z',
			creator: 'me',
			reviewers: ['me'],
		},
		{
			id: 1,
			project: 'Payments & Billing',
			repository: 'ledger',
			title: 'Same number',
			created: '2026-01-04T00:00:00Z',
			creator: 'me',
		},
		{
			id: 5,
			project: 'Web',
			repository: 'site',
			title: 'Merged',
			created: '2025-12-01T00:00:00Z',
			closed: '2026-01-05T00:00:00Z',
			status: 'completed',
			creator: 'me',
		},
	],
};

suite('Azure DevOps Server filtered search', () => {
	suite('addressing', () => {
		for (const [connectionUrl, relativeDirectoryPrefix] of [
			['https://server.test/tfs', undefined],
			['https://server.test/tfs/Default%20Collection', undefined],
			// A server that reports the collection below its own virtual directory.
			['https://server.test/tfs/Default%20Collection', 'tfs/'],
		] as const) {
			test(`discovers the collection and reads below it once, addressed at ${connectionUrl}${relativeDirectoryPrefix != null ? ` (directory '${relativeDirectoryPrefix}…')` : ''}`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					connectionUrl: connectionUrl,
					collections: [collection],
					relativeDirectoryPrefix: relativeDirectoryPrefix,
				});
				await withManager(server, async (manager, target) => {
					const orgs = await manager.listOrgs({ ...target });
					assert.ok(!orgs.fetchFailed, JSON.stringify(orgs.warnings));
					assert.deepEqual(
						orgs.items.map(o => o.name),
						['Default Collection'],
					);

					const repos = await manager.listRepos({ ...target, org: 'Default Collection', project: 'Web' });
					assert.ok(!repos.fetchFailed, JSON.stringify(repos.warnings));
					assert.deepEqual(repos.items.map(r => r.name).sort(), ['api', 'site']);

					const allRepos = await manager.listRepos({ ...target, org: 'Default Collection' });
					assert.ok(!allRepos.fetchFailed, JSON.stringify(allRepos.warnings));
					assert.deepEqual(allRepos.items.map(r => r.name).sort(), ['api', 'ledger', 'site']);

					const search = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
					assert.ok(!search.fetchFailed, JSON.stringify(search.warnings));
					assert.equal(search.items.length, collection.workItems.length);

					// Issue reads go through the SDK's per-project routes, which this fake doesn't serve: only where
					// they are sent matters here.
					await manager.listIssuesPage({ ...target });

					const paths = server.requests.map(r => decodeURIComponent(r.url.pathname));
					assert.ok(
						paths.some(p => p === '/tfs/Default Collection/Web/_apis/wit/wiql'),
						paths.join('\n'),
					);
					assert.ok(
						!paths.some(p => p.includes('/Default Collection/Default Collection/')),
						paths.join('\n'),
					);
				});
			});
		}

		test('searches a collection whose name reads as an escape when it is not encoded', async () => {
			// The collection name is a path segment the server decodes, so sent as is `R%26D` names the collection `R&D`:
			// both the WIQL query and the hydration of what it matched have to encode it to reach this one.
			const escaped: FakeCollection = {
				name: 'R%26D',
				projects: ['Lab'],
				workItems: [
					{ id: 7, project: 'Lab', title: 'Prototype', createdBy: 'me', assignedTo: 'me' },
					{ id: 8, project: 'Lab', title: 'Survey' },
				],
				pullRequests: [],
			};
			const server = createServer({ installation: 'https://server.test/tfs', collections: [escaped] });
			await withManager(server, async (manager, target) => {
				const search = await manager.searchIssuesPage({ ...target, org: 'R%26D' });
				assert.ok(!search.fetchFailed, JSON.stringify(search.warnings));
				assert.deepEqual(search.items.map(i => i.title).sort(), ['Prototype', 'Survey']);
			});
		});
	});

	suite('page size', () => {
		test('reads a page size that is not a finite number as the default, on both searches', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const issues = await manager.searchIssuesPage({
					...target,
					org: 'Default Collection',
					itemsPerPage: Number.NaN,
				});
				assert.ok(!issues.fetchFailed, JSON.stringify(issues.warnings));
				assert.equal(issues.items.length, collection.workItems.length);
				assert.equal(issues.hasMore, false);

				const pulls = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { states: ['all'] },
					itemsPerPage: Number.NaN,
				});
				assert.ok(!pulls.fetchFailed, JSON.stringify(pulls.warnings));
				assert.equal(pulls.items.length, collection.pullRequests.length);
				assert.equal(pulls.hasMore, false);
			});
		});
	});

	suite('criteria', () => {
		test('refuses a malformed date before reading anything, and only for its own count scope', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const repos = [{ namespace: 'Default Collection', name: 'site', project: 'Web' }];
				const bad = { updatedAfter: '2026-01-05T00:00:00Z' };

				const issues = await manager.countIssues({
					...target,
					scopes: [
						{ key: 'good', org: 'Default Collection' },
						{ key: 'bad', org: 'Default Collection', criteria: bad },
					],
				});
				assert.deepEqual(
					issues.items.map(i => i.key),
					['good'],
				);
				assert.match(issues.warnings[0].message, /count scope 'bad'.*invalid updatedAfter/);

				const pulls = await manager.countPullRequests({
					...target,
					scopes: [
						{ key: 'good', repos: repos, criteria: { states: ['all'] } },
						{ key: 'bad', repos: repos, criteria: { states: ['all'], ...bad } },
					],
				});
				assert.deepEqual(
					pulls.items.map(i => [i.key, i.count]),
					[['good', 3]],
				);
				assert.match(pulls.warnings[0].message, /count scope 'bad'.*invalid updatedAfter/);

				const count = server.requests.length;
				const search = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: bad,
				});
				assert.equal(search.fetchFailed, true);
				assert.equal(server.requests.length, count, 'nothing is drained for a search it would refuse');
			});
		});
	});

	suite('capabilities', () => {
		test('declares only what the server search implements, and leaves Azure DevOps Services unchanged', () => {
			const manager = createIntegrationManager(createFakeRuntime());
			try {
				const server = manager.getSupportedFilters(id);
				assert.deepEqual(server.issueSearch, {
					relationships: ['authored', 'assigned', 'any-assignee', 'unassigned'],
					text: true,
					labels: true,
					milestone: false,
					updatedAfter: true,
					createdAfter: true,
					withoutLinkedPullRequest: false,
					states: true,
					sorts: [
						'updated:desc',
						'updated:asc',
						'created:desc',
						'created:asc',
						'closed:desc',
						'closed:asc',
						'comments:desc',
						'comments:asc',
						'title:desc',
						'title:asc',
					],
				});
				assert.deepEqual(server.pullRequestSearch, {
					relationships: [
						PullRequestFilter.Author,
						PullRequestFilter.Assignee,
						PullRequestFilter.ReviewRequested,
					],
					states: ['open', 'closed', 'merged', 'all'],
					text: true,
					updatedAfter: true,
					createdAfter: true,
					includeArchived: false,
					draft: true,
					repositoryScope: true,
					organizationScope: true,
					sorts: ['updated:desc', 'updated:asc', 'created:desc', 'created:asc'],
					changedSince: false,
				});

				const services = manager.getSupportedFilters(GitCloudHostIntegrationId.AzureDevOps);
				assert.deepEqual(services.issueSearch.relationships, []);
				assert.deepEqual(services.pullRequestSearch.relationships, []);
			} finally {
				manager.dispose();
			}
		});
	});

	suite('work items', () => {
		for (const connectionUrl of ['https://server.test/tfs', 'https://server.test/tfs/Default%20Collection']) {
			test(`searches one collection below ${connectionUrl}, applying the collection exactly once`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					connectionUrl: connectionUrl,
					collections: [collection],
				});
				await withManager(server, async (manager, target) => {
					const result = await manager.searchIssuesPage({
						...target,
						criteria: { relationships: ['authored', 'assigned'] },
					});
					assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
					assert.deepEqual(
						result.items.map(i => i.id),
						['3', '2', '1'],
						'one WIQL OR: the item matching both relationships is served once',
					);
					assert.deepEqual(
						result.items.map(i => i.project?.name),
						['Web', 'Payments & Billing', 'Payments & Billing'],
					);

					const wiql = server.requests.filter(r => r.url.pathname.endsWith('/_apis/wit/wiql'));
					assert.equal(wiql.length, 1);
					assert.equal(decodeURIComponent(wiql[0].url.pathname), '/tfs/Default Collection/_apis/wit/wiql');
					for (const request of server.requests) {
						assert.ok(!request.url.pathname.includes('Collection/Default'), request.url.href);
						assert.ok(request.url.pathname.startsWith('/tfs/'), request.url.href);
					}
				});
			});
		}

		for (const [category, terminal] of [
			['Proposed', false],
			['InProgress', false],
			['Resolved', true],
			['Completed', true],
			['Removed', true],
		] as const) {
			test(`${category} work items without dates appear in the matching search and count only`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					collections: [{ ...collection, stateCategory: category }],
				});
				await withManager(server, async (manager, target) => {
					for (const state of ['open', 'closed'] as const) {
						const result = await manager.searchIssuesPage({
							...target,
							org: collection.name,
							criteria: { state: state },
						});
						assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
						const matches = terminal === (state === 'closed');
						assert.equal(result.items.length, matches ? collection.workItems.length : 0);
						for (const item of result.items) {
							assert.equal(item.closedDate, undefined);
							assert.equal(item.state, terminal ? 'closed' : 'opened');
						}
						const count = await manager.countIssues({
							...target,
							scopes: [{ key: state, org: collection.name, criteria: { state: state } }],
						});
						assert.equal(count.fetchFailed, undefined, JSON.stringify(count.warnings));
						assert.equal(count.items[0].count, result.items.length);
					}
					assert.equal(
						server.requests.filter(r => r.url.pathname.endsWith('/states')).length,
						collection.projects.length,
					);
				});
			});
		}

		test('the same state name in different projects follows each project workflow', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [
					{ ...collection, stateCategoryByProject: { Web: 'Removed', 'Payments & Billing': 'InProgress' } },
				],
			});
			await withManager(server, async (manager, target) => {
				for (const state of ['open', 'closed'] as const) {
					const result = await manager.searchIssuesPage({
						...target,
						org: collection.name,
						criteria: { state: state },
					});
					assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
					assert.ok(result.items.length > 0);
					assert.ok(result.items.every(item => (item.project?.name === 'Web') === (state === 'closed')));
				}
			});
		});

		test('failed workflow metadata fails filtered search and count instead of guessing from dates', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [{ ...collection, failStates: true }],
			});
			await withManager(server, async (manager, target) => {
				const result = await manager.searchIssuesPage({
					...target,
					org: collection.name,
					criteria: { state: 'closed' },
				});
				assert.equal(result.fetchFailed, true);
				assert.deepEqual(result.items, []);
				const count = await manager.countIssues({
					...target,
					scopes: [{ key: 'closed', org: collection.name, criteria: { state: 'closed' } }],
				});
				assert.equal(count.fetchFailed, true);
				assert.deepEqual(count.items, []);
				assert.ok(!server.requests.some(r => r.url.pathname.endsWith('/wiql')));
			});
		});

		test('bounds a repository scope by its project, with an encoded project name', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.searchIssuesPage({
					...target,
					repos: [{ namespace: 'Default Collection', name: 'ledger', project: 'Payments & Billing' }],
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(
					result.items.map(i => i.id),
					['2', '1'],
				);
				const body = server.requests.find(r => r.url.pathname.endsWith('/wiql'))!.body!;
				assert.match(body, /\[System\.TeamProject\] IN \('Payments & Billing'\)/);
			});
		});

		test('pages past the first page with a cursor and the count agrees with the list', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const criteria = { relationships: ['unassigned' as const] };
				const counted = await manager.countIssues({
					...target,
					scopes: [{ key: 'unassigned', org: 'Default Collection', criteria: criteria }],
				});
				assert.equal(counted.fetchFailed, undefined, JSON.stringify(counted.warnings));
				assert.deepEqual(counted.items, [
					{ key: 'unassigned', count: 2, exceedsProviderLimit: false, providerLimit: 20000 },
				]);

				// `unassigned` describes the work item, not the caller, so it needs a scope of its own.
				const first = await manager.searchIssuesPage({
					...target,
					org: 'Default Collection',
					criteria: criteria,
					itemsPerPage: 1,
				});
				assert.deepEqual(
					first.items.map(i => i.id),
					['5'],
				);
				assert.equal(first.hasMore, true);
				const second = await manager.searchIssuesPage({
					...target,
					org: 'Default Collection',
					criteria: criteria,
					itemsPerPage: 1,
					cursor: first.cursor,
				});
				assert.deepEqual(
					second.items.map(i => i.id),
					['4'],
				);
				assert.equal(second.hasMore, false);
				assert.equal(first.items.length + second.items.length, counted.items[0].count);
			});
		});

		test('refuses a cursor produced under another query instead of restarting it', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const first = await manager.searchIssuesPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: ['unassigned'] },
					itemsPerPage: 1,
				});
				assert.ok(first.cursor != null);
				const resumed = await manager.searchIssuesPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: ['unassigned'], sort: 'created:desc' },
					cursor: first.cursor,
				});
				assert.equal(resumed.fetchFailed, true);
				assert.deepEqual(resumed.items, []);
			});
		});

		test('refuses a search that would have to span collections', async () => {
			const other = { ...collection, name: 'Other' };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection, other] });
			await withManager(server, async (manager, target) => {
				const count = server.requests.length;
				const unscoped = await manager.searchIssuesPage({
					...target,
					criteria: { relationships: ['assigned'] },
				});
				assert.equal(unscoped.fetchFailed, true);
				assert.match(unscoped.warnings[0].message, /pass `org`/);

				const mixed = await manager.searchIssuesPage({
					...target,
					repos: [
						{ namespace: 'Default Collection', name: 'a', project: 'Web' },
						{ namespace: 'Other', name: 'b', project: 'Web' },
					],
				});
				assert.equal(mixed.fetchFailed, true);
				assert.equal(
					server.requests.slice(count).filter(r => r.url.pathname.endsWith('/wiql')).length,
					0,
					'nothing is queried before the scope is settled',
				);

				const scoped = await manager.searchIssuesPage({
					...target,
					org: 'Other',
					criteria: { relationships: ['assigned'] },
				});
				assert.ok(!scoped.fetchFailed, JSON.stringify(scoped.warnings));
				assert.ok(
					server.requests.some(r => decodeURIComponent(r.url.pathname) === '/tfs/Other/_apis/wit/wiql'),
				);
			});
		});

		test('reports exactly the limit as a complete result and past it as a quantified ceiling', async () => {
			for (const [matches, expectation] of [
				[20000, { count: 20000, exceeds: false }],
				[20001, { count: undefined, exceeds: true }],
			] as const) {
				const server = createServer({
					installation: 'https://server.test/tfs',
					collections: [collection],
					wiqlMatches: matches,
				});
				await withManager(server, async (manager, target) => {
					const counted = await manager.countIssues({
						...target,
						scopes: [{ key: 'all', org: 'Default Collection' }],
					});
					assert.deepEqual(counted.items, [
						{
							key: 'all',
							count: expectation.count,
							exceedsProviderLimit: expectation.exceeds,
							providerLimit: 20000,
						},
					]);

					const page = await manager.searchIssuesPage({
						...target,
						org: 'Default Collection',
						itemsPerPage: 2,
					});
					assert.equal(page.hasMore, true, 'the reachable window still pages');
					assert.equal(page.page.truncated, expectation.exceeds || undefined, String(matches));
					const omission = page.warnings[0]?.omission;
					if (expectation.exceeds) {
						assert.deepEqual(omission, {
							kind: 'provider-limit',
							recovery: 'none',
							limit: 20000,
							sort: 'updated:desc',
						});
					} else {
						assert.equal(page.warnings.length, 0, JSON.stringify(page.warnings));
					}
				});
			}
		});

		test('refuses a continuation whose snapshot expired instead of resuming against a changed set', async () => {
			const items: FakeWorkItem[] = [5, 4, 3, 2, 1].map(i => ({ id: i, project: 'Web', title: `Item ${i}` }));
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [{ ...collection, workItems: items }],
			});
			await withManager(server, async (manager, target) => {
				const first = await manager.searchIssuesPage({ ...target, org: 'Default Collection', itemsPerPage: 2 });
				assert.deepEqual(
					first.items.map(i => i.id),
					['5', '4'],
				);

				// A fresh manager has none of the first page's snapshot, as after it expired.
				manager.dispose();
				const resumed = server.createManager();
				try {
					await resumed.refreshConnections();
					const count = server.requests.length;
					const second = await resumed.searchIssuesPage({
						...target,
						org: 'Default Collection',
						itemsPerPage: 2,
						cursor: first.cursor,
					});
					assert.equal(second.fetchFailed, true);
					assert.match(second.warnings[0].message, /expired; restart the read/);
					assert.ok(
						!server.requests.slice(count).some(r => r.url.pathname.endsWith('/wiql')),
						'no re-query is resumed against',
					);
				} finally {
					resumed.dispose();
				}
			});
		});

		test('pages a stable snapshot while the set changes under the pagination', async () => {
			const items: FakeWorkItem[] = [5, 4, 3, 2, 1].map(i => ({ id: i, project: 'Web', title: `Item ${i}` }));
			const mutable = { ...collection, workItems: items };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [mutable] });
			await withManager(server, async (manager, target) => {
				const scope = { ...target, org: 'Default Collection', itemsPerPage: 2 };
				const first = await manager.searchIssuesPage(scope);
				mutable.workItems = [{ id: 9, project: 'Web', title: 'Moved ahead' }, ...items.filter(i => i.id !== 4)];
				const second = await manager.searchIssuesPage({ ...scope, cursor: first.cursor });
				const third = await manager.searchIssuesPage({ ...scope, cursor: second.cursor });
				assert.deepEqual(
					[first, second, third].flatMap(r => r.items.map(i => i.id)),
					['5', '4', '3', '2', '1'],
					'every work item of the snapshot, once, whatever changed',
				);
			});
		});

		test('keeps a collection pagination when a count discovers a newly added project', async () => {
			const mutable = {
				...collection,
				projects: [...collection.projects],
				workItems: [5, 4, 3, 2, 1].map(id => ({ id: id, project: 'Web', title: `Item ${id}` })),
			};
			const server = createServer({ installation: 'https://server.test/tfs', collections: [mutable] });
			await withManager(server, async (manager, target) => {
				const scope = { ...target, org: 'Default Collection', itemsPerPage: 2 };
				const first = await manager.searchIssuesPage(scope);
				mutable.projects.push('New project');
				const count = await manager.countIssues({ ...target, scopes: [{ key: 'all', org: scope.org }] });
				assert.equal(count.fetchFailed, undefined);
				const requests = server.requests.length;
				const second = await manager.searchIssuesPage({ ...scope, cursor: first.cursor });
				assert.equal(second.fetchFailed, undefined, JSON.stringify(second.warnings));
				assert.deepEqual(
					second.items.map(i => i.id),
					['3', '2'],
				);
				assert.ok(
					!server.requests.slice(requests).some(r => /\/(?:wiql|workItemTypes|states)$/.test(r.url.pathname)),
				);
			});
		});

		test('keeps a pagination on its own snapshot when the same query starts again', async () => {
			const items: FakeWorkItem[] = [5, 4, 3, 2, 1].map(i => ({ id: i, project: 'Web', title: `Item ${i}` }));
			const mutable = { ...collection, workItems: items };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [mutable] });
			await withManager(server, async (manager, target) => {
				const scope = { ...target, org: 'Default Collection', itemsPerPage: 2 };
				const first = await manager.searchIssuesPage(scope);
				// Another consumer starts the same query after the set changed, while the first is still paging.
				mutable.workItems = [9, 8, 7, 6, ...items.map(i => i.id)].map(i => ({
					id: i,
					project: 'Web',
					title: `Item ${i}`,
				}));
				const other = await manager.searchIssuesPage(scope);
				assert.deepEqual(
					other.items.map(i => i.id),
					['9', '8'],
				);

				const second = await manager.searchIssuesPage({ ...scope, cursor: first.cursor });
				const third = await manager.searchIssuesPage({ ...scope, cursor: second.cursor });
				assert.deepEqual(
					[first, second, third].flatMap(r => r.items.map(i => i.id)),
					['5', '4', '3', '2', '1'],
					'the earlier pagination reads the snapshot its first page queried',
				);
				const otherNext = await manager.searchIssuesPage({ ...scope, cursor: other.cursor });
				assert.deepEqual(
					otherNext.items.map(i => i.id),
					['7', '6'],
				);
			});
		});

		test('resolves a project created after discovery on the next first page', async () => {
			const growing = { ...collection, projects: [...collection.projects], workItems: [...collection.workItems] };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [growing] });
			await withManager(server, async (manager, target) => {
				const before = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
				assert.ok(!before.fetchFailed, JSON.stringify(before.warnings));

				growing.projects.push('New');
				growing.workItems.push({ id: 9, project: 'New', title: 'In a new project' });
				const after = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
				assert.ok(!after.fetchFailed, JSON.stringify(after.warnings));
				assert.equal(after.items[0].id, '9');
				assert.equal(after.items[0].project?.name, 'New');
			});
		});

		test('counts a project created after discovery, as the search it previews does', async () => {
			const growing = { ...collection, projects: [...collection.projects], workItems: [...collection.workItems] };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [growing] });
			await withManager(server, async (manager, target) => {
				const before = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
				assert.ok(!before.fetchFailed, JSON.stringify(before.warnings));

				growing.projects.push('New');
				growing.workItems.push({ id: 9, project: 'New', title: 'In a new project' });
				const repos = [{ namespace: 'Default Collection', name: 'new-repo', project: 'New' }];
				const counted = await manager.countIssues({ ...target, scopes: [{ key: 'new', repos: repos }] });
				assert.deepEqual(counted.items, [
					{ key: 'new', count: 1, exceedsProviderLimit: false, providerLimit: 20000 },
				]);

				const listed = await manager.searchIssuesPage({ ...target, repos: repos });
				assert.equal(listed.items.length, counted.items[0].count);
			});
		});

		test('retries a failed collection in broadenIssues from its page marker', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [collection],
				failFirstWiql: true,
			});
			await withManager(server, async (manager, target) => {
				const other = { ...target, name: 'Default Collection', connectionId: target.connectionId };
				const first = await manager.broadenIssues({
					orgs: [other, { ...other, name: 'Missing' }],
				});
				assert.equal(first.fetchFailed, true);

				const retried = await manager.broadenIssues({
					orgs: [other, { ...other, name: 'Missing' }],
					cursor: first.cursor,
				});
				assert.deepEqual(
					retried.items.map(i => i.id),
					['5', '4', '3', '2', '1'],
					JSON.stringify(retried.warnings),
				);
			});
		});

		test('re-reads the projects when broadenIssues retries a first page from its page marker', async () => {
			const growing = { ...collection, projects: [...collection.projects], workItems: [...collection.workItems] };
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [growing],
				failFirstWiql: true,
			});
			await withManager(server, async (manager, target) => {
				const org = { ...target, name: 'Default Collection', connectionId: target.connectionId };
				const first = await manager.broadenIssues({ orgs: [org, { ...org, name: 'Missing' }] });
				assert.equal(first.fetchFailed, true);

				// A project created between the failed first page and its retry.
				growing.projects.push('New');
				growing.workItems.push({ id: 9, project: 'New', title: 'In a new project' });
				const retried = await manager.broadenIssues({
					orgs: [org, { ...org, name: 'Missing' }],
					cursor: first.cursor,
				});
				assert.deepEqual(
					retried.items.map(i => i.id),
					['9', '5', '4', '3', '2', '1'],
					JSON.stringify(retried.warnings),
				);
			});
		});

		test('counts a match set a server refuses past the limit as exceeding it', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [collection],
				wiqlMatches: 25000,
				wiqlLimitIgnoresTop: true,
			});
			await withManager(server, async (manager, target) => {
				const counted = await manager.countIssues({
					...target,
					scopes: [{ key: 'all', org: 'Default Collection' }],
				});
				assert.deepEqual(counted.items, [
					{ key: 'all', count: undefined, exceedsProviderLimit: true, providerLimit: 20000 },
				]);

				const page = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
				assert.equal(page.fetchFailed, true);
				assert.match(page.warnings[0].message, /more than 20000 results/);
			});
		});

		test('keeps two accounts apart in the id snapshot their continuations page through', async () => {
			// The token's `microHash` keeps 3 hex digits, so two accounts' credentials can share it; a snapshot keyed on
			// it would hand one account's continuation the other's ids. `@Me` makes the two accounts' match sets
			// differ, so a swapped snapshot is visible in what page 2 serves.
			const installation = 'https://server.test/tfs';
			const assigned = (who: string, ids: number[]) =>
				ids.map(i => ({ id: i, project: 'Web', title: `Item ${i}`, assignedTo: who }));
			const server = createServer({
				installation: installation,
				collections: [
					{ ...collection, workItems: [...assigned('me', [10, 11, 12]), ...assigned('someone', [20, 21])] },
				],
				accounts: [
					{ tokenId: 'connection', token: 'me-token', baseUrl: installation },
					{ tokenId: 'secondary', token: 'someone-token', baseUrl: installation },
				],
			});
			await withManager(server, async (manager, target) => {
				const scope = {
					...target,
					org: 'Default Collection',
					criteria: { relationships: ['assigned' as const] },
					itemsPerPage: 1,
				};
				const mineFirst = await manager.searchIssuesPage(scope);
				const theirsFirst = await manager.searchIssuesPage({ ...scope, connectionId: 'secondary' });
				const mineNext = await manager.searchIssuesPage({ ...scope, cursor: mineFirst.cursor });
				const theirsNext = await manager.searchIssuesPage({
					...scope,
					connectionId: 'secondary',
					cursor: theirsFirst.cursor,
				});

				assert.deepEqual(
					[mineFirst, mineNext].flatMap(r => r.items.map(i => i.id)),
					['12', '11'],
				);
				assert.deepEqual(
					[theirsFirst, theirsNext].flatMap(r => r.items.map(i => i.id)),
					['21', '20'],
					'each account pages through its own matches',
				);
			});
		});

		/** One token connected to two installations below one host, each served by its own fake. */
		function createTwoInstallations(one: FakeCollection, two: FakeCollection) {
			const first = createServer({ installation: 'https://server.test/one', collections: [one] });
			const second = createServer({ installation: 'https://server.test/two', collections: [two] });
			const runtime = first.runtime;
			const secondFetch = second.runtime.http.fetch;
			const firstFetch = runtime.http.fetch;
			runtime.http.fetch = (input, init) =>
				new URL(input).pathname.startsWith('/two/') ? secondFetch(input, init) : firstFetch(input, init);
			const connection = (tokenId: string, domain: string) => ({
				tokenId: tokenId,
				provider: toCloudIntegrationType[id],
				type: 'pat',
				domain: domain,
			});
			runtime.account.fetchGkApi = async path =>
				json({
					data:
						path === 'v1/provider-tokens'
							? [
									{
										...connection('one', 'https://server.test/one'),
										secondaries: [connection('two', 'https://server.test/two')],
									},
								]
							: {
									...connection(
										path.endsWith('/two') ? 'two' : 'one',
										path.endsWith('/two') ? 'https://server.test/two' : 'https://server.test/one',
									),
									accessToken: 'me-token',
									expiresIn: 3600,
									scopes: '',
								},
				});
			return createIntegrationManager(runtime);
		}

		test('keeps one token connected to two installations on one host from sharing their discovery', async () => {
			// Two installations below one host, each with its own collection, and the same token on both.
			const alpha = { ...collection, name: 'Alpha' };
			const beta = {
				...collection,
				name: 'Beta',
				projects: ['Beta Project'],
				workItems: [{ id: 50, project: 'Beta Project', title: 'Beta item' }],
			};
			const manager = createTwoInstallations(alpha, beta);
			try {
				await manager.refreshConnections();
				const configured = manager.getConfigured(id);
				assert.equal(configured.length, 2);
				const target = (connectionId: string) => ({
					providerId: id,
					connectionId: connectionId,
					domain: configured[0].domain,
				});

				const one = await manager.searchIssuesPage({
					...target('one'),
					criteria: { relationships: ['assigned'] },
				});
				assert.ok(!one.fetchFailed, JSON.stringify(one.warnings));
				const two = await manager.searchIssuesPage({ ...target('two'), org: 'Beta' });
				assert.ok(!two.fetchFailed, JSON.stringify(two.warnings));
				assert.deepEqual(
					two.items.map(i => i.id),
					['50'],
				);
				assert.equal(two.items[0].project?.resourceName, 'Beta');
			} finally {
				manager.dispose();
			}
		});

		test("reads each installation's own state categories for a collection and project they share by name", async () => {
			// The same collection and project on two installations, whose processes close the same state differently.
			const open = { ...collection, workItems: [{ id: 60, project: 'Web', title: 'Open here' }] };
			const closed = { ...open, stateCategory: 'Completed' };
			const manager = createTwoInstallations(open, closed);
			try {
				await manager.refreshConnections();
				const configured = manager.getConfigured(id);
				const target = (connectionId: string) => ({
					providerId: id,
					connectionId: connectionId,
					domain: configured[0].domain,
					org: 'Default Collection',
					criteria: { state: 'all' as const },
				});
				const one = await manager.searchIssuesPage(target('one'));
				const two = await manager.searchIssuesPage(target('two'));
				assert.ok(!one.fetchFailed && !two.fetchFailed, JSON.stringify([one.warnings, two.warnings]));
				assert.deepEqual([one.items[0].closed, two.items[0].closed], [false, true]);
			} finally {
				manager.dispose();
			}
		});

		test('drops only the scope the provider refuses, keeping its siblings in the batch', async () => {
			const other = { ...collection, name: 'Other' };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection, other] });
			await withManager(server, async (manager, target) => {
				const counted = await manager.countIssues({
					...target,
					scopes: [
						{ key: 'healthy', org: 'Default Collection' },
						{
							key: 'mixed',
							repos: [
								{ namespace: 'Default Collection', name: 'a', project: 'Web' },
								{ namespace: 'Other', name: 'b', project: 'Web' },
							],
						},
					],
				});
				assert.equal(counted.fetchFailed, true);
				assert.deepEqual(counted.items, [
					{ key: 'healthy', count: 5, exceedsProviderLimit: false, providerLimit: 20000 },
				]);
				assert.equal(counted.warnings.length, 1);
				assert.match(counted.warnings[0].message, /span several collections/);
			});
		});

		test('isolates a failed count batch from the others', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [collection],
				failWiqlFor: /Unassigned/,
			});
			await withManager(server, async (manager, target) => {
				const counted = await manager.countIssues({
					...target,
					scopes: [{ key: 'bad', org: 'Default Collection', criteria: { text: 'Unassigned' } }],
				});
				assert.equal(counted.fetchFailed, true);
				assert.deepEqual(counted.items, []);
				assert.equal(counted.warnings.length, 1);
			});
		});

		test('broadens a collection through the search rather than a repository drain', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.broadenIssues({
					orgs: [{ ...target, name: 'Default Collection' }],
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(result.broadenedProviderIds, [id]);
				assert.deepEqual(
					result.items.map(i => i.id),
					['5', '4', '3', '2', '1'],
					'every open work item of the collection, assigned or not',
				);
				assert.ok(!server.requests.some(r => r.url.pathname.includes('/_apis/git/repositories')));
			});
		});

		test('refuses the search when project discovery was incomplete', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [collection],
				failProjectFor: 'Default Collection',
			});
			await withManager(server, async (manager, target) => {
				const result = await manager.searchIssuesPage({
					...target,
					criteria: { relationships: ['assigned'] },
				});
				assert.equal(result.fetchFailed, true);
				assert.ok(!server.requests.some(r => r.url.pathname.endsWith('/wiql')));
			});
		});
	});

	suite('pull requests', () => {
		test('unions relationships per repository, keeps project and repository identity, and orders the page', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: {
						relationships: [PullRequestFilter.Author, PullRequestFilter.ReviewRequested],
						sort: 'created:desc',
					},
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(
					result.items.map(pr => `${pr.project?.name}/${pr.repository?.repo}#${pr.id}`),
					['Payments & Billing/ledger#1', 'Web/site#2', 'Web/api#3', 'Web/site#1'],
					'PR #1 in two projects stays two rows; PR #3 matching both relationships is one',
				);
			});
		});

		test('applies text, draft, state and dates exactly, and the count matches the list', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const repos = [{ namespace: 'Default Collection', name: 'site', project: 'Web' }];
				const cases: [PullRequestSearchCriteria, string[]][] = [
					[{ text: 'fix' }, ['2']],
					[{ draft: false }, ['1']],
					[{ states: ['merged'] }, ['5']],
					// Several states are one drain: the count is their union, the total the list pages through.
					[{ states: ['open', 'merged'] }, ['5', '2', '1']],
					[{ states: ['all'], updatedAfter: '2026-01-03' }, ['5', '2']],
				];
				for (const [criteria, expected] of cases) {
					const list = await manager.searchPullRequestsPage({ ...target, repos: repos, criteria: criteria });
					assert.ok(!list.fetchFailed, JSON.stringify(list.warnings));
					assert.deepEqual(
						list.items.map(pr => pr.id),
						expected,
						JSON.stringify(criteria),
					);

					const counted = await manager.countPullRequests({
						...target,
						scopes: [{ key: 'k', repos: repos, criteria: criteria }],
					});
					assert.equal(counted.items[0]?.count, expected.length, JSON.stringify(criteria));
				}
			});
		});

		test('pages with a keyset cursor without losing later-page matches', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const seen: string[] = [];
				let cursor: string | undefined;
				for (let i = 0; i < 10; i++) {
					const page = await manager.searchPullRequestsPage({
						...target,
						org: 'Default Collection',
						criteria: { states: ['all'] },
						itemsPerPage: 2,
						cursor: cursor,
					});
					assert.ok(!page.fetchFailed, JSON.stringify(page.warnings));
					seen.push(...page.items.map(pr => `${pr.project?.name}#${pr.id}`));
					if (!page.hasMore) break;

					cursor = page.cursor;
				}
				assert.equal(seen.length, collection.pullRequests.length);
				assert.equal(new Set(seen).size, seen.length);
			});
		});

		test('refuses a repository name that would widen the route instead of encoding it', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const count = server.requests.length;
				const result = await manager.searchPullRequestsPage({
					...target,
					repos: [{ namespace: 'Default Collection', name: '..', project: 'Web' }],
				});
				assert.equal(result.fetchFailed, true);
				assert.ok(
					!server.requests.slice(count).some(r => r.url.pathname.endsWith('/_apis/git/pullRequests')),
					'no project-wide read is issued in its place',
				);
			});
		});

		test('bounds a facet drain by the rows it read, not by the rows the states kept', async () => {
			const many: FakePullRequest[] = Array.from({ length: 2500 }, (_, i) => ({
				id: i + 1,
				project: 'Web',
				repository: 'site',
				title: `PR ${i + 1}`,
				created: '2026-01-01T00:00:00Z',
				status: i < 3 ? 'abandoned' : 'active',
			}));
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [{ ...collection, pullRequests: many }],
			});
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
					criteria: { states: ['closed', 'merged'] },
				});
				const reads = server.requests.filter(r => r.url.pathname.endsWith('/pullRequests')).length;
				assert.equal(reads, 10, 'stops at 1,000 rows read');
				assert.equal(result.page.truncated, true);

				// Its count is unknown past the bound, never the rows read presented as a total or a floor.
				const counted = await manager.countPullRequests({
					...target,
					scopes: [
						{
							key: 'k',
							repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
							criteria: { states: ['closed', 'merged'] },
						},
					],
				});
				assert.deepEqual(counted.items, [
					{ key: 'k', count: undefined, exceedsProviderLimit: false, providerLimit: undefined },
				]);
			});
		});

		test('reads each collection projects once, however many of its repositories are searched', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				// The connect-time discovery runs detached; let it finish so only the search's own reads are counted.
				await new Promise(resolve => setTimeout(resolve, 0));
				const count = server.requests.length;
				const result = await manager.searchPullRequestsPage({
					...target,
					repos: [
						{ namespace: 'Default Collection', name: 'site', project: 'Web' },
						{ namespace: 'Default Collection', name: 'api', project: 'Web' },
						{ namespace: 'Default Collection', name: 'ledger', project: 'Payments & Billing' },
					],
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				const discovery = server.requests.slice(count).filter(r => r.url.pathname.endsWith('/_apis/projects'));
				assert.equal(discovery.length, 1);
			});
		});

		// The SDK reports the next page with each one; the drain must follow it rather than count pages itself, and
		// refuse a continuation that doesn't advance instead of re-reading rows into the union.
		for (const [label, continuation, expectFailure] of [
			['follows a non-sequential continuation', (page: number) => (page === 1 ? 3 : null), false],
			['refuses a continuation that does not advance', (page: number) => page, true],
		] as const) {
			test(`${label} from the provider`, async () => {
				const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
				// The service, not the published facade: the test reaches the integration to stub its SDK read.
				const manager = createIntegrationService(server.runtime);
				try {
					await manager.refreshConnections();
					const [connection] = manager.getConfigured(id);
					const target = { providerId: id, connectionId: connection.id, domain: connection.domain };
					const integration = await manager.get(id, connection.domain);
					const api = await (
						integration as unknown as {
							getProvidersApi(): Promise<{ providers: Record<string, Record<string, unknown>> }>;
						}
					).getProvidersApi();
					const requested: number[] = [];
					api.providers[id].getPullRequestsForRepoFn = (input: { page?: number }) => {
						const page = input.page ?? 1;
						requested.push(page);
						const next = continuation(page);
						return Promise.resolve({
							data: [{ ...fakeProviderPullRequest(page), id: String(page) }],
							pageInfo: { hasNextPage: next != null, nextPage: next, currentPage: page },
						});
					};

					const result = await manager.searchPullRequestsPage({
						...target,
						repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
					});
					if (expectFailure) {
						assert.equal(result.fetchFailed, true);
						assert.deepEqual(requested, [1]);
					} else {
						assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
						assert.deepEqual(requested, [1, 3], 'the page the provider named, not a local counter');
						assert.deepEqual(result.items.map(pr => pr.id).sort(), ['1', '3']);
					}
				} finally {
					manager.dispose();
				}
			});
		}

		test('never serves one query the cached drain of another, even across a continuation', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const repos = [{ namespace: 'Default Collection', name: 'site', project: 'Web' }];
				// Every state, so each query has more than one page at one row per page.
				const all = { states: ['all' as const] };
				const first = await manager.searchPullRequestsPage({
					...target,
					repos: repos,
					criteria: all,
					itemsPerPage: 1,
				});
				// Different queries drain while the first pagination is open, and each count reads its own drain;
				// `draft: false` is its own query, never the drain of an omitted draft filter.
				const counted = await manager.countPullRequests({
					...target,
					scopes: [
						{ key: 'drafts', repos: repos, criteria: { ...all, draft: true } },
						{ key: 'non-drafts', repos: repos, criteria: { ...all, draft: false } },
						{ key: 'any', repos: repos, criteria: all },
					],
				});
				assert.deepEqual(
					counted.items.map(i => [i.key, i.count]),
					[
						['drafts', 1],
						['non-drafts', 2],
						['any', 3],
					],
				);

				const next = await manager.searchPullRequestsPage({
					...target,
					repos: repos,
					criteria: all,
					itemsPerPage: 1,
					cursor: first.cursor,
				});
				assert.ok(!next.fetchFailed, JSON.stringify(next.warnings));
				assert.equal(next.items.length, 1, 'the continuation still pages its own drain');
			});
		});

		test('keeps a pagination on its own drain when the same query starts again', async () => {
			const mutable = { ...collection, pullRequests: [...collection.pullRequests] };
			const server = createServer({ installation: 'https://server.test/tfs', collections: [mutable] });
			await withManager(server, async (manager, target) => {
				const scope = {
					...target,
					repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
					criteria: { states: ['all' as const], sort: 'updated:desc' as const },
					itemsPerPage: 1,
				};
				// By last change (Azure's close date, else creation): Merged (Jan 5), Draft fix (Jan 3), Old (Jan 1).
				const first = await manager.searchPullRequestsPage(scope);
				assert.equal(typeof first.items[0].capturedAt, 'number');
				assert.equal(typeof first.items[0].captureId, 'string');
				assert.deepEqual(
					first.items.map(pr => pr.id),
					['5'],
				);

				// Old is completed mid-pagination, moving it ahead of the position already served, and another
				// consumer starts the same query. A shared drain would hand the first pagination the new order, where
				// resuming after Merged skips Old.
				mutable.pullRequests = mutable.pullRequests.map(p =>
					p.repository === 'site' && p.id === 1
						? { ...p, status: 'completed', closed: '2026-02-01T00:00:00Z' }
						: p,
				);
				const other = await manager.searchPullRequestsPage(scope);
				assert.deepEqual(
					other.items.map(pr => pr.id),
					['1'],
				);

				assert.notEqual(other.items[0].captureId, first.items[0].captureId);
				const pages = [first];
				while (pages.at(-1)!.cursor != null) {
					pages.push(await manager.searchPullRequestsPage({ ...scope, cursor: pages.at(-1)!.cursor }));
				}
				assert.deepEqual(
					pages.flatMap(p => p.items.map(pr => pr.id)),
					['5', '2', '1'],
					'the earlier pagination reads the drain its first page read',
				);
				const retained = pages.at(-1)!.items[0];
				assert.equal(retained.capturedAt, first.items[0].capturedAt);
				assert.equal(retained.captureId, first.items[0].captureId);
				const replay = await manager.searchPullRequestsPage({ ...scope, cursor: pages[1].cursor });
				assert.notEqual(replay.items[0], retained);
				assert.equal(replay.items[0].capturedAt, retained.capturedAt);
				assert.equal(replay.items[0].captureId, retained.captureId);
			});
		});

		test('keeps a pagination being read while other searches start', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const repos = [{ namespace: 'Default Collection', name: 'site', project: 'Web' }];
				const scope = { ...target, repos: repos, criteria: { states: ['all' as const] }, itemsPerPage: 1 };
				const first = await manager.searchPullRequestsPage(scope);

				// Thirty other searches start, each with its own drain, before the pagination reads its next page.
				for (let i = 0; i < 30; i++) {
					const other = await manager.searchPullRequestsPage({
						...target,
						repos: repos,
						criteria: { states: ['all'], text: `query ${i}` },
					});
					assert.ok(!other.fetchFailed, JSON.stringify(other.warnings));
				}

				const next = await manager.searchPullRequestsPage({ ...scope, cursor: first.cursor });
				assert.ok(!next.fetchFailed, JSON.stringify(next.warnings));
				assert.equal(next.items.length, 1);
			});
		});

		test('counts from a search just read, but drains again once that drain is a minute old', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			const realNow = Date.now;
			try {
				await withManager(server, async (manager, target) => {
					const scope = {
						repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
						criteria: { states: ['all' as const] },
					};
					const pulls = () => server.requests.filter(r => r.url.pathname.endsWith('/pullRequests')).length;
					await manager.searchPullRequestsPage({ ...target, ...scope });
					const drained = pulls();

					await manager.countPullRequests({ ...target, scopes: [{ key: 'k', ...scope }] });
					assert.equal(pulls(), drained, 'the count right after its search reads that drain');

					// Counting again does not keep the drain alive: past a minute from the drain it is read afresh.
					const start = realNow();
					Date.now = () => start + 30 * 1000;
					await manager.countPullRequests({ ...target, scopes: [{ key: 'k', ...scope }] });
					assert.equal(pulls(), drained);
					Date.now = () => start + 61 * 1000;
					await manager.countPullRequests({ ...target, scopes: [{ key: 'k', ...scope }] });
					assert.ok(pulls() > drained, 'a live count drains again');
				});
			} finally {
				Date.now = realNow;
			}
		});

		test('bounds the drains kept for counts however many searches start', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			// The service, not the published facade: the test reaches the integration to read its cache sizes.
			const manager = createIntegrationService(server.runtime);
			try {
				await manager.refreshConnections();
				const [connection] = manager.getConfigured(id);
				const target = { providerId: id, connectionId: connection.id, domain: connection.domain };
				for (let i = 0; i < 30; i++) {
					await manager.searchPullRequestsPage({
						...target,
						repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
						criteria: { states: ['all'], text: `query ${i}` },
					});
				}
				// Capacity is enforced after the call that exceeds it, in a microtask.
				await new Promise(resolve => setTimeout(resolve, 0));

				const integration = (await manager.get(id, connection.domain)) as unknown as {
					_latestPullRequestSearches: { size: number };
				};
				assert.ok(
					integration._latestPullRequestSearches.size <= 20,
					String(integration._latestPullRequestSearches.size),
				);
			} finally {
				manager.dispose();
			}
		});

		test('refuses a continuation whose drain expired or belongs to another connection', async () => {
			const installation = 'https://server.test/tfs';
			const server = createServer({
				installation: installation,
				collections: [collection],
				accounts: [
					{ tokenId: 'connection', token: 'me-token', baseUrl: installation },
					{ tokenId: 'secondary', token: 'someone-token', baseUrl: installation },
				],
			});
			await withManager(server, async (manager, target) => {
				const scope = {
					...target,
					org: 'Default Collection',
					criteria: { relationships: [PullRequestFilter.Author] },
					itemsPerPage: 1,
				};
				const first = await manager.searchPullRequestsPage(scope);
				assert.ok(first.cursor != null);

				// The same query on another account: its drain was never read, so the cursor has nothing to resume.
				const count = server.requests.length;
				const foreign = await manager.searchPullRequestsPage({
					...scope,
					connectionId: 'secondary',
					cursor: first.cursor,
				});
				assert.equal(foreign.fetchFailed, true);
				assert.match(foreign.warnings[0].message, /restart the read without a cursor/);
				assert.ok(
					!server.requests.slice(count).some(r => r.url.pathname.endsWith('/pullRequests')),
					'nothing is drained to resume against',
				);

				// A fresh manager has none of the drains, as after they expired.
				const resumed = server.createManager();
				try {
					await resumed.refreshConnections();
					const expired = await resumed.searchPullRequestsPage({ ...scope, cursor: first.cursor });
					assert.equal(expired.fetchFailed, true);
					assert.match(expired.warnings[0].message, /expired/);
				} finally {
					resumed.dispose();
				}
			});
		});

		test('keeps two accounts on one installation apart', async () => {
			const installation = 'https://server.test/tfs';
			const server = createServer({
				installation: installation,
				collections: [collection],
				accounts: [
					{ tokenId: 'connection', token: 'me-token', baseUrl: installation },
					{ tokenId: 'secondary', token: 'someone-token', baseUrl: installation },
				],
			});
			await withManager(server, async (manager, target) => {
				const criteria = { relationships: [PullRequestFilter.Author] };
				const mine = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: criteria,
				});
				const theirs = await manager.searchPullRequestsPage({
					...target,
					connectionId: 'secondary',
					org: 'Default Collection',
					criteria: criteria,
				});
				assert.equal(mine.items.length, 3, 'open pull requests created by the primary account');
				assert.equal(theirs.items.length, 1, 'the second account reads its own identity, not a cached drain');

				const secondaryRequests = server.requests.filter(r => r.token === 'someone-token');
				assert.ok(secondaryRequests.length > 0);
				assert.ok(
					secondaryRequests.every(
						r =>
							!r.url.searchParams.has('searchCriteria.creatorId') ||
							r.url.searchParams.get('searchCriteria.creatorId') === 'someone',
					),
				);
			});
		});

		for (const connectionUrl of ['https://server.test/tfs', 'https://server.test/tfs/Default%20Collection']) {
			test(`the account-wide my pull requests read addresses each collection once below ${connectionUrl}`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					connectionUrl: connectionUrl,
					collections: [collection],
				});
				await withManager(server, async (manager, target) => {
					const result = await manager.listPullRequestsPage({
						...target,
						states: ['all'],
						filters: [PullRequestFilter.Author],
					});
					assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
					assert.equal(result.items.length, 4);
					for (const request of server.requests) {
						assert.ok(
							!decodeURIComponent(request.url.pathname).includes('Default Collection/Default Collection'),
							request.url.href,
						);
					}
				});
			});
		}

		for (const connectionUrl of ['https://server.test/tfs', 'https://server.test/tfs/Default%20Collection']) {
			test(`the legacy my pull requests read uses the collection identity below ${connectionUrl}`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					connectionUrl: connectionUrl,
					collections: [collection],
				});
				const service = createIntegrationService(server.runtime);
				try {
					await service.refreshConnections();
					const result = await service.getMyPullRequests([id]);
					assert.ok(result != null && result.error == null, String(result?.error));
					assert.deepEqual(
						result.value?.map(pr => `${pr.repository.repo}#${pr.id}`).sort(),
						['api#3', 'ledger#1', 'site#1', 'site#2'],
						'open PRs the user created or reviews, by the collection identity',
					);
					for (const request of server.requests) {
						assert.ok(
							!decodeURIComponent(request.url.pathname).includes('Default Collection/Default Collection'),
							request.url.href,
						);
					}
				} finally {
					service.dispose();
				}
			});
		}

		test('the existing relationship-filtered reads use the collection identity and a Basic credential', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			await withManager(server, async (manager, target) => {
				const repoScoped = await manager.listPullRequestsPage({
					...target,
					repos: [{ namespace: 'Default Collection', name: 'site', project: 'Web' }],
					states: ['all'],
					filters: [PullRequestFilter.Author],
				});
				assert.ok(!repoScoped.fetchFailed, JSON.stringify(repoScoped.warnings));
				assert.deepEqual(repoScoped.items.map(pr => pr.id).sort(), ['1', '5']);

				const accountWide = await manager.listPullRequestsPage({
					...target,
					states: ['all'],
					filters: [PullRequestFilter.Author],
				});
				assert.ok(!accountWide.fetchFailed, JSON.stringify(accountWide.warnings));
				assert.equal(accountWide.items.length, 4, 'every pull request the user created in the collection');
			});
		});

		test('fails the search, rather than serving a partial union, when a facet read fails', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [collection] });
			const fetch = server.runtime.http.fetch;
			server.runtime.http.fetch = async (input, init) => {
				const discovery = azureRestDiscoveryResponse(input);
				if (discovery != null) return discovery;

				const url = new URL(input);
				if (/\/Web\/_apis\/git\/pullRequests$/i.test(decodeURIComponent(url.pathname))) {
					return json({ message: 'boom' }, 401);
				}
				return fetch(input, init);
			};
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({ ...target, org: 'Default Collection' });
				assert.equal(result.fetchFailed, true);
				assert.deepEqual(result.items, []);
				assert.equal(result.warnings[0].kind, 'auth');
			});
		});
	});

	suite('group reviewers (#5917)', () => {
		/**
		 * Pull requests whose reviewer is a group. The user is a member of `web-team` and `api-team` directly, and of
		 * `contributors` only through `web-team`; not of `web-other`. Azure's reviewer filter by the user's own id finds
		 * none of them, only #3, which also names the user directly.
		 */
		const groupCollection: FakeCollection = {
			name: 'Default Collection',
			projects: ['Web', 'Api'],
			workItems: [],
			groups: [
				{ id: 'web-team', members: ['me'] },
				{ id: 'web-other', members: ['someone'] },
				{ id: 'api-team', members: ['me'] },
				{ id: 'contributors', members: ['web-team', 'someone'] },
			],
			pullRequests: [
				{
					id: 1,
					project: 'Web',
					repository: 'site',
					title: 'Team',
					created: '2026-01-08T00:00:00Z',
					reviewers: ['web-team'],
				},
				{
					id: 2,
					project: 'Web',
					repository: 'site',
					title: 'Other team',
					created: '2026-01-07T00:00:00Z',
					reviewers: ['web-other'],
				},
				{
					id: 3,
					project: 'Web',
					repository: 'site',
					title: 'Team and me',
					created: '2026-01-06T00:00:00Z',
					reviewers: ['web-team', 'me'],
				},
				{
					id: 4,
					project: 'Api',
					repository: 'svc',
					title: 'Api team',
					created: '2026-01-05T00:00:00Z',
					reviewers: ['api-team'],
				},
				{
					id: 5,
					project: 'Web',
					repository: 'site',
					title: 'Mine',
					created: '2026-01-04T00:00:00Z',
					creator: 'me',
				},
				{
					id: 6,
					project: 'Web',
					repository: 'site',
					title: 'Nested group',
					created: '2026-01-03T00:00:00Z',
					reviewers: ['contributors'],
				},
				// A group of another project can review a pull request here, as Azure allows.
				{
					id: 7,
					project: 'Web',
					repository: 'site',
					title: 'Cross-project team',
					created: '2026-01-02T00:00:00Z',
					reviewers: ['api-team'],
				}, // Merged: a group's request is only followed while a pull request is open; the user's own always is.
				{
					id: 8,
					project: 'Web',
					repository: 'site',
					title: 'Merged team review',
					created: '2025-12-01T00:00:00Z',
					closed: '2026-01-01T00:00:00Z',
					status: 'completed',
					reviewers: ['web-team'],
				},
				{
					id: 9,
					project: 'Web',
					repository: 'site',
					title: 'Merged review of mine',
					created: '2025-11-01T00:00:00Z',
					closed: '2026-01-01T00:00:00Z',
					status: 'completed',
					reviewers: ['me'],
				},
				// The user's own pull requests: a group of theirs asked to review one isn't asking them; the user named
				// on one is.
				{
					id: 10,
					project: 'Web',
					repository: 'site',
					title: 'Mine, my team reviews',
					created: '2026-01-09T00:00:00Z',
					creator: 'me',
					reviewers: ['web-team'],
				},
				{
					id: 11,
					project: 'Web',
					repository: 'site',
					title: 'Mine, I review',
					created: '2026-01-10T00:00:00Z',
					creator: 'me',
					reviewers: ['me'],
				},
			],
		};

		/** Each pull request read, as `project:filter:status`, the filter being the reviewer, `creator=…` or `all`. */
		function pullRequestReads(server: ReturnType<typeof createServer>): string[] {
			return server.requests
				.filter(r => /\/pullRequests$/i.test(r.url.pathname))
				.map(r => {
					const project = decodeURIComponent(r.url.pathname).split('/').at(-4);
					const reviewer = r.url.searchParams.get('searchCriteria.reviewerId');
					const creator = r.url.searchParams.get('searchCriteria.creatorId');
					const status = r.url.searchParams.get('searchCriteria.status');
					return `${project}:${reviewer ?? (creator != null ? `creator=${creator}` : 'all')}:${status}`;
				})
				.sort();
		}

		function identityReads(server: ReturnType<typeof createServer>): string[] {
			return server.requests
				.filter(r => /\/_apis\/identit(?:ies|ybatch)$/.test(r.url.pathname))
				.map(r => `${r.method} ${decodeURIComponent(r.url.pathname)}`);
		}

		function groupMarks(pr: { reviewRequests?: { reviewer: { id: string }; isMyGroup?: boolean }[] } | undefined) {
			return pr?.reviewRequests?.map(r => [r.reviewer.id, r.isMyGroup ?? false]);
		}

		test("the filtered search finds pull requests any of the user's groups reviews, in any project", async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: [PullRequestFilter.ReviewRequested], sort: 'created:desc' },
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(
					result.items.map(pr => pr.id),
					['11', '1', '3', '4', '6', '7'],
					"a group the user isn't in finds nothing, nor one asked to review the user's own pull request; nested and other-project groups do",
				);
				assert.deepEqual(
					pullRequestReads(server),
					['Api:all:active', 'Web:all:active'],
					'open pull requests: one read of each project, whatever the number of groups',
				);
				assert.deepEqual(identityReads(server), [
					'GET /tfs/Default Collection/_apis/identities',
					'POST /tfs/Default Collection/_apis/identitybatch',
				]);

				const byId = new Map(result.items.map(pr => [pr.id, pr]));
				assert.deepEqual(groupMarks(byId.get('1')), [['web-team', true]]);
				assert.deepEqual(groupMarks(byId.get('3')), [
					['web-team', true],
					['me', false],
				]);
				assert.deepEqual(
					groupMarks(byId.get('6')),
					[['contributors', true]],
					'a group reached through another',
				);
				assert.deepEqual(groupMarks(byId.get('7')), [['api-team', true]]);

				const counted = await manager.countPullRequests({
					...target,
					scopes: [
						{
							key: 'k',
							org: 'Default Collection',
							criteria: { relationships: [PullRequestFilter.ReviewRequested] },
						},
					],
				});
				assert.equal(counted.items[0]?.count, 6, 'the count includes what the groups find');
			});
		});

		test("the filtered search over closed states follows only the user's own requests there", async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: {
						relationships: [PullRequestFilter.ReviewRequested],
						states: ['all'],
						sort: 'created:desc',
					},
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(
					result.items.map(pr => pr.id),
					['11', '1', '3', '4', '6', '7', '9'],
					"#9 names the user; #8, merged, only the user's team",
				);
				assert.deepEqual(
					pullRequestReads(server),
					['Api:all:active', 'Api:me:all', 'Web:all:active', 'Web:me:all'],
					'open pull requests read whole, closed ones through the filter for the user',
				);

				server.requests.length = 0;
				const merged = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: [PullRequestFilter.ReviewRequested], states: ['merged'] },
				});
				assert.deepEqual(
					merged.items.map(pr => pr.id),
					['9'],
				);
				assert.deepEqual(
					pullRequestReads(server),
					['Api:me:completed', 'Web:me:completed'],
					'no read of every pull request',
				);
			});
		});

		test('the filtered search reads no groups for authored pull requests alone', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: [PullRequestFilter.Author] },
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(
					result.items.map(pr => pr.id),
					['11', '10', '5'],
				);
				assert.deepEqual(identityReads(server), []);
				assert.deepEqual(pullRequestReads(server), ['Api:creator=me:active', 'Web:creator=me:active']);
			});
		});

		test('the filtered search keeps what names the user, and reports the collection, when the groups cannot be read', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [groupCollection],
				failGroups: 401,
			});
			await withManager(server, async (manager, target) => {
				const result = await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { relationships: [PullRequestFilter.ReviewRequested], sort: 'created:desc' },
				});
				assert.deepEqual(
					result.items.map(pr => pr.id),
					['11', '3'],
				);
				assert.equal(
					result.page.truncated,
					true,
					'the missing group reviews are not presented as a complete result',
				);
				assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
				assert.equal(result.warnings[0].kind, 'auth', 'the refusal keeps its kind');
				assert.notEqual(result.warnings[0].scope, undefined, 'scoped to the collection, not the connection');

				const counted = await manager.countPullRequests({
					...target,
					scopes: [
						{
							key: 'k',
							org: 'Default Collection',
							criteria: { relationships: [PullRequestFilter.ReviewRequested] },
						},
					],
				});
				assert.equal(counted.items[0]?.count, undefined, 'an incomplete search is not counted');
			});
		});

		test("the account-wide read finds pull requests any of the user's groups reviews and marks those requests", async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.listPullRequestsPage({
					...target,
					filters: [PullRequestFilter.ReviewRequested],
				});
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(result.items.map(pr => pr.id).sort(), ['1', '11', '3', '4', '6', '7']);
				assert.deepEqual(pullRequestReads(server), ['Api:all:active', 'Web:all:active']);
				assert.deepEqual(groupMarks(result.items.find(pr => pr.id === '7')), [['api-team', true]]);
			});
		});

		test('the account-wide read keeps what the user reviews directly when the groups cannot be read, and says so', async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [groupCollection],
				failGroups: 500,
			});
			await withManager(server, async (manager, target) => {
				const result = await manager.listPullRequestsPage({
					...target,
					filters: [PullRequestFilter.ReviewRequested],
				});
				assert.deepEqual(result.items.map(pr => pr.id).sort(), ['11', '3']);
				assert.equal(
					result.fetchFailed,
					true,
					'the missing group reviews are not presented as a complete read',
				);
				assert.ok(result.warnings.length > 0);
			});
		});

		test('the account-wide read reads no groups for authored pull requests alone', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			await withManager(server, async (manager, target) => {
				const result = await manager.listPullRequestsPage({ ...target, filters: [PullRequestFilter.Author] });
				assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
				assert.deepEqual(result.items.map(pr => pr.id).sort(), ['10', '11', '5']);
				assert.deepEqual(identityReads(server), []);
			});
		});

		test("the legacy my pull requests read finds pull requests any of the user's groups reviews", async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [groupCollection] });
			const service = createIntegrationService(server.runtime);
			try {
				await service.refreshConnections();
				const result = await service.getMyPullRequests([id]);
				assert.ok(result != null && result.error == null, String(result?.error));
				assert.deepEqual(
					result.value?.map(pr => pr.id).sort(),
					['1', '10', '11', '3', '4', '5', '6', '7'],
					"the user's authored and reviewed pull requests, including the groups', but not another group's",
				);
				assert.deepEqual(groupMarks(result.value?.find(pr => pr.id === '6')), [['contributors', true]]);
			} finally {
				service.dispose();
			}
		});

		test("the legacy my pull requests read keeps the user's own pull requests when the groups cannot be read", async () => {
			const server = createServer({
				installation: 'https://server.test/tfs',
				collections: [groupCollection],
				failGroups: 500,
			});
			const service = createIntegrationService(server.runtime);
			try {
				await service.refreshConnections();
				const result = await service.getMyPullRequests([id]);
				assert.ok(result != null && result.error == null, String(result?.error));
				assert.deepEqual(
					result.value?.map(pr => pr.id).sort(),
					['10', '11', '3', '5'],
					'what the user authored or reviews by name',
				);
			} finally {
				service.dispose();
			}
		});
	});
});

suite('Azure DevOps Server current-account identity (#5916)', () => {
	/** Two collections where the user has a different id in each, and neither is the server-level `server-me`. */
	const collections: FakeCollection[] = [
		{
			name: 'Default Collection',
			projects: ['Web'],
			workItems: [],
			pullRequests: [
				{
					id: 1,
					project: 'Web',
					repository: 'site',
					title: 'Mine',
					created: '2026-01-01T00:00:00Z',
					creator: 'me-a',
				},
				{
					id: 2,
					project: 'Web',
					repository: 'site',
					title: 'To review',
					created: '2026-01-02T00:00:00Z',
					creator: 'someone',
					reviewers: ['me-a', 'other'],
				},
			],
		},
		{
			name: 'Second',
			projects: ['Api'],
			workItems: [],
			pullRequests: [
				{
					id: 1,
					project: 'Api',
					repository: 'svc',
					title: 'Mine too',
					created: '2026-01-03T00:00:00Z',
					creator: 'me-b',
				},
				{
					id: 2,
					project: 'Api',
					repository: 'svc',
					title: 'Reviewing',
					created: '2026-01-04T00:00:00Z',
					creator: 'me-a',
					reviewers: ['me-b'],
				},
			],
		},
	];
	const identities = { 'Default Collection': 'me-a', Second: 'me-b' };

	function rows(items: readonly PullRequestShape[]) {
		return items
			.map(pr => ({
				pr: `${pr.repository?.owner}/${pr.repository?.repo}#${pr.id}`,
				authoredByMe: pr.authoredByMe,
				viewer: pr.viewer?.id,
			}))
			.sort((a, b) => a.pr.localeCompare(b.pr));
	}

	test('the sweep resolves authorship and the viewer per collection, not by the server-level id', async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
		});
		await withManager(server, async (manager, target) => {
			const result = await manager.sweepPullRequests({ targets: [target], states: ['all'] });
			assert.ok(!result.fetchFailed, JSON.stringify(result.warnings));
			assert.deepEqual(rows(result.items), [
				{ pr: 'Default Collection/site#1', authoredByMe: true, viewer: 'me-a' },
				{ pr: 'Default Collection/site#2', authoredByMe: false, viewer: 'me-a' },
				{ pr: 'Second/svc#1', authoredByMe: true, viewer: 'me-b' },
				// Created by the id the user has in the OTHER collection, which is a different identity here.
				{ pr: 'Second/svc#2', authoredByMe: false, viewer: 'me-b' },
			]);

			// The viewer is what a consumer matches the reviewer entries against.
			for (const pr of result.items.filter(pr => pr.authoredByMe === false)) {
				assert.ok(
					pr.reviewRequests?.some(r => r.reviewer.id === pr.viewer?.id),
					`${pr.repository?.owner}#${pr.id} is requested from the viewer`,
				);
			}

			const identityReads = server.requests.filter(r => /\/_apis\/connectionData$/i.test(r.url.pathname));
			assert.equal(
				identityReads.filter(r => decodeURIComponent(r.url.pathname).includes('/Second/')).length,
				1,
				'the identity the filters resolved is reused, not read again for the rows',
			);
		});
	});

	test('the account-wide and repo-scoped page reads resolve authorship per collection', async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
		});
		await withManager(server, async (manager, target) => {
			const accountWide = await manager.listPullRequestsPage({ ...target, states: ['all'] });
			assert.ok(!accountWide.fetchFailed, JSON.stringify(accountWide.warnings));
			assert.deepEqual(
				rows(accountWide.items).map(r => [r.pr, r.authoredByMe, r.viewer]),
				[
					['Default Collection/site#1', true, 'me-a'],
					['Default Collection/site#2', false, 'me-a'],
					['Second/svc#1', true, 'me-b'],
					['Second/svc#2', false, 'me-b'],
				],
			);

			// No relationship filter, so nothing resolved the collection's id before the rows were mapped.
			const repoScoped = await manager.listPullRequestsPage({
				...target,
				repos: [{ namespace: 'Second', name: 'svc', project: 'Api' }],
				states: ['all'],
			});
			assert.ok(!repoScoped.fetchFailed, JSON.stringify(repoScoped.warnings));
			assert.deepEqual(rows(repoScoped.items), [
				{ pr: 'Second/svc#1', authoredByMe: true, viewer: 'me-b' },
				{ pr: 'Second/svc#2', authoredByMe: false, viewer: 'me-b' },
			]);
		});
	});

	test('the batch and branch reads resolve authorship by the target collection', async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
		});
		await withManager(server, async (manager, target) => {
			const batch = await manager.getPullRequestsBatch({
				...target,
				targets: [
					{ key: 'a', owner: 'Default Collection', repo: 'site', project: 'Web', number: 1 },
					{ key: 'b', owner: 'Second', repo: 'svc', project: 'Api', number: 1 },
					{ key: 'c', owner: 'Second', repo: 'svc', project: 'Api', number: 2 },
				],
			});
			assert.ok(!batch.fetchFailed, JSON.stringify(batch.warnings));
			assert.deepEqual(
				batch.items.map(i => [i.key, i.pullRequest?.authoredByMe, i.pullRequest?.viewer?.id]),
				[
					['a', true, 'me-a'],
					['b', true, 'me-b'],
					['c', false, 'me-b'],
				],
			);

			const branches = await manager.getPullRequestsForBranches({
				...target,
				targets: [{ key: 'k', owner: 'Second', repo: 'svc', project: 'Api', branch: 'feature' }],
			});
			assert.ok(!branches.fetchFailed, JSON.stringify(branches.warnings));
			assert.deepEqual(rows(branches.items[0]?.pullRequests ?? []), [
				{ pr: 'Second/svc#1', authoredByMe: true, viewer: 'me-b' },
				{ pr: 'Second/svc#2', authoredByMe: false, viewer: 'me-b' },
			]);
		});
	});

	test('an unreachable collection identity preserves PRs from healthy collections', async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
			failIdentityFor: ['Second'],
		});
		await withManager(server, async (manager, target) => {
			const page = await manager.listPullRequestsPage({ ...target, states: ['all'] });
			const sweep = await manager.sweepPullRequests({ targets: [target], states: ['all'] });
			for (const result of [page, sweep]) {
				assert.equal(result.fetchFailed, true);
				assert.deepEqual(
					rows(result.items),
					[
						{ pr: 'Default Collection/site#1', authoredByMe: true, viewer: 'me-a' },
						{ pr: 'Default Collection/site#2', authoredByMe: false, viewer: 'me-a' },
					],
					JSON.stringify(result.warnings),
				);
				assert.deepEqual(
					result.warnings.map(w => ({ kind: w.kind, isAuth: w.isAuth, cause: w.cause, scope: w.scope })),
					[
						{
							kind: 'other',
							isAuth: false,
							cause: { reason: 'unreachable' },
							scope: { resourceId: 'Second-id', projectId: 'Api' },
						},
					],
				);
			}
		});
	});

	test("a collection refusing the credential its identity is read with is that collection's auth failure (#6032)", async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
			failIdentityFor: ['Second'],
			failIdentityStatus: 401,
		});
		// The server-level connection data, which the probe that confirms the credential reads.
		const serverIdentityReads = () =>
			server.requests.filter(r => r.url.pathname.toLowerCase() === '/tfs/_apis/connectiondata').length;
		await withManager(server, async (manager, target) => {
			const before = serverIdentityReads();
			const page = await manager.listPullRequestsPage({ ...target, states: ['all'] });
			assert.equal(serverIdentityReads(), before + 1, 'the credential was probed before the refusal was trusted');
			const sweep = await manager.sweepPullRequests({ targets: [target], states: ['all'] });
			assert.equal(serverIdentityReads(), before + 1, 'and the sweep reuses that probe');
			for (const result of [page, sweep]) {
				assert.equal(result.fetchFailed, true);
				assert.deepEqual(
					rows(result.items),
					[
						{ pr: 'Default Collection/site#1', authoredByMe: true, viewer: 'me-a' },
						{ pr: 'Default Collection/site#2', authoredByMe: false, viewer: 'me-a' },
					],
					"the other collection's pull requests survive",
				);
				assert.deepEqual(
					result.warnings.map(w => ({ kind: w.kind, isAuth: w.isAuth, scope: w.scope })),
					[{ kind: 'auth', isAuth: true, scope: { resourceId: 'Second-id', projectId: 'Api' } }],
					'scoped to the collection, since the credential itself checks out',
				);
			}
		});
	});

	test("a collection whose identity can't be read leaves only its rows' authorship unknown", async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
			failIdentityFor: ['Second'],
		});
		await withManager(server, async (manager, target) => {
			const batch = await manager.getPullRequestsBatch({
				...target,
				targets: [
					{ key: 'a', owner: 'Default Collection', repo: 'site', project: 'Web', number: 1 },
					{ key: 'b', owner: 'Second', repo: 'svc', project: 'Api', number: 1 },
					{ key: 'c', owner: 'Second', repo: 'svc', project: 'Api', number: 2 },
				],
			});
			assert.ok(!batch.fetchFailed, JSON.stringify(batch.warnings));
			assert.deepEqual(
				batch.items.map(i => [i.key, i.pullRequest?.id, i.pullRequest?.authoredByMe, i.pullRequest?.viewer]),
				[
					['a', '1', true, { id: 'me-a' }],
					['b', '1', undefined, undefined],
					['c', '2', undefined, undefined],
				],
				'never matched against the server-level id instead',
			);
			assert.equal(
				server.requests.filter(r =>
					/\/Second\/_apis\/connectionData$/i.test(decodeURIComponent(r.url.pathname)),
				).length,
				1,
				"a collection whose id can't be read is asked once per read, not once per row",
			);

			const page = await manager.listPullRequestsPage({
				...target,
				repos: [
					{ namespace: 'Default Collection', name: 'site', project: 'Web' },
					{ namespace: 'Second', name: 'svc', project: 'Api' },
				],
				states: ['all'],
			});
			assert.ok(!page.fetchFailed, JSON.stringify(page.warnings));
			assert.deepEqual(rows(page.items), [
				{ pr: 'Default Collection/site#1', authoredByMe: true, viewer: 'me-a' },
				{ pr: 'Default Collection/site#2', authoredByMe: false, viewer: 'me-a' },
				{ pr: 'Second/svc#1', authoredByMe: undefined, viewer: undefined },
				{ pr: 'Second/svc#2', authoredByMe: undefined, viewer: undefined },
			]);
		});
	});

	test("the batch read resolves the collection's id even when the server-level account can't be read", async () => {
		const server = createServer({
			installation: 'https://server.test/tfs',
			collections: collections,
			identities: identities,
			failServerIdentity: true,
		});
		await withManager(server, async (manager, target) => {
			const batch = await manager.getPullRequestsBatch({
				...target,
				targets: [{ key: 'b', owner: 'Second', repo: 'svc', project: 'Api', number: 1 }],
			});
			assert.ok(!batch.fetchFailed, JSON.stringify(batch.warnings));
			assert.deepEqual(
				batch.items.map(i => [i.key, i.pullRequest?.authoredByMe, i.pullRequest?.viewer?.id]),
				[['b', true, 'me-b']],
				'the same answer the sweep and page reads give, which never read the server-level account',
			);
		});
	});

	// A consumer parsing `{vdir}/{collection}/_git/{repo}` itself, as a remote does, names collection `{vdir}` and
	// project `{collection}` for a repository named after its project; the search settles it as a remote's reads do.
	suite('project-less repository scope behind a virtual directory', () => {
		const projectless: FakeCollection = {
			name: 'DefaultCollection',
			projects: ['Web', 'Payments'],
			workItems: [
				{ id: 1, project: 'Web', title: 'In Web' },
				{ id: 2, project: 'Payments', title: 'Elsewhere' },
			],
			pullRequests: [
				{ id: 1, project: 'Web', repository: 'Web', title: 'In Web', created: '2026-01-01T00:00:00Z' },
				{
					id: 2,
					project: 'Payments',
					repository: 'ledger',
					title: 'Elsewhere',
					created: '2026-01-02T00:00:00Z',
				},
			],
		};
		const cases = [
			{
				connectionUrl: 'https://server.test/tfs',
				scope: { namespace: 'tfs', name: 'Web', project: 'DefaultCollection' },
			},
			{
				connectionUrl: 'https://server.test/tfs/DefaultCollection',
				scope: { namespace: 'tfs', name: 'Web', project: 'DefaultCollection' },
			},
			// Already settled, as a consumer that knows the connection's collection names it: read as given.
			{
				connectionUrl: 'https://server.test/tfs/DefaultCollection',
				scope: { namespace: 'DefaultCollection', name: 'Web', project: 'Web' },
			},
		];
		for (const { connectionUrl, scope } of cases) {
			test(`searches and counts ${scope.namespace}/${scope.project}/_git/${scope.name} in its own project below ${connectionUrl}`, async () => {
				const server = createServer({
					installation: 'https://server.test/tfs',
					connectionUrl: connectionUrl,
					collections: [projectless],
				});
				await withManager(server, async (manager, target) => {
					const issues = await manager.searchIssuesPage({ ...target, repos: [scope] });
					assert.ok(!issues.fetchFailed, JSON.stringify(issues.warnings));
					assert.deepEqual(
						issues.items.map(i => i.id),
						['1'],
					);
					const wiql = server.requests.find(r => r.url.pathname.endsWith('/wiql'))!;
					assert.equal(wiql.url.pathname, '/tfs/DefaultCollection/_apis/wit/wiql');
					assert.match(wiql.body!, /\[System\.TeamProject\] IN \('Web'\)/);

					const pulls = await manager.searchPullRequestsPage({ ...target, repos: [scope] });
					assert.ok(!pulls.fetchFailed, JSON.stringify(pulls.warnings));
					assert.deepEqual(
						pulls.items.map(p => p.title),
						['In Web'],
					);

					const counts = { key: 'k', repos: [scope] };
					const issueCount = await manager.countIssues({ ...target, scopes: [counts] });
					assert.equal(issueCount.items[0]?.count, 1, JSON.stringify(issueCount.warnings));
					const pullCount = await manager.countPullRequests({ ...target, scopes: [counts] });
					assert.equal(pullCount.items[0]?.count, 1, JSON.stringify(pullCount.warnings));

					for (const request of server.requests) {
						assert.ok(!request.url.pathname.startsWith('/tfs/tfs/'), request.url.href);
					}
				});
			});
		}

		// Both parse as project `DefaultCollection`, so only their settled projects show the list merges two queries.
		test('orders a list of project-less scopes by the projects they settle to', async () => {
			const server = createServer({ installation: 'https://server.test/tfs', collections: [projectless] });
			await withManager(server, async (manager, target) => {
				const web = { namespace: 'tfs', name: 'Web', project: 'DefaultCollection' };
				const payments = { namespace: 'tfs', name: 'Payments', project: 'DefaultCollection' };

				const merged = await manager.listIssuesPage({
					...target,
					repos: [web, payments],
					sort: 'priority:desc',
				});
				assert.ok(
					merged.warnings?.some(w =>
						w.message.includes("Cannot order by 'priority:desc' across several projects"),
					),
					JSON.stringify(merged.warnings),
				);

				const single = await manager.listIssuesPage({ ...target, repos: [web], sort: 'priority:desc' });
				assert.ok(
					!single.warnings?.some(w => w.message.includes('Cannot order by')),
					JSON.stringify(single.warnings),
				);
			});
		});
	});
});

suite('Azure DevOps Server token limited to one collection (#6071)', () => {
	const installation = 'https://server.test/tfs';
	const defaultCollection: FakeCollection = { ...collection, name: 'DefaultCollection' };
	const site = { namespace: 'Default Collection', name: 'site', project: 'Web' };

	function azureServerRemote(owner: string, repo: string): GitRemote {
		return {
			name: 'origin',
			scheme: 'https://',
			provider: { id: 'azure-devops', domain: 'server.test', owner: owner, repoName: repo, custom: false },
		} as unknown as GitRemote;
	}

	type Read = { fetchFailed?: boolean; warnings: { kind: string; message: string }[] };

	function assertRead(name: string, result: Read): void {
		assert.ok(!result.fetchFailed, `${name}: ${JSON.stringify(result.warnings)}`);
		assert.deepEqual(result.warnings, [], name);
	}

	function connectionDataPaths(server: ReturnType<typeof createServer>): string[] {
		return server.requests
			.map(r => decodeURIComponent(r.url.pathname))
			.filter(p => p.toLowerCase().endsWith('/_apis/connectiondata'));
	}

	test('reads through the collection of an open repository when the server root refuses the token', async () => {
		const server = createServer({
			installation: installation,
			collections: [collection],
			tokenCollection: 'Default Collection',
		});
		server.runtime.repositories.getOpenRemotes = () =>
			Promise.resolve([azureServerRemote('Default Collection', 'Web/_git/site')]);
		await withManager(server, async (manager, target) => {
			const account = await manager.getCurrentAccount({ ...target });
			assertRead('getCurrentAccount', account);
			assert.equal(account.account?.username, 'me');

			const mine = await manager.listPullRequestsPage({ ...target });
			assertRead('listPullRequestsPage (account-wide)', mine);
			assert.ok(mine.items.length > 0, 'the account-wide list reads the collection');

			assertRead(
				'searchPullRequestsPage',
				await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { states: ['all'] },
				}),
			);

			const issues = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
			assertRead('searchIssuesPage', issues);
			assert.equal(issues.items.length, collection.workItems.length);

			// Issue lists go through the SDK's per-project routes, which this fake doesn't serve: only that the
			// credential is no longer refused matters here.
			const list = await manager.listIssuesPage({ ...target, org: 'Default Collection' });
			assert.deepEqual(
				list.warnings.filter(w => w.kind === 'auth'),
				[],
				'the issue list is not refused',
			);

			const repo = await manager.listPullRequestsPage({ ...target, repos: [site] });
			assertRead('listPullRequestsPage (repo)', repo);
			assert.equal(repo.items.length, 2);

			// Only the server-level account lookup is refused (the connection and the first read each make one):
			// once the token's collection is known, nothing is asked of the server level again, not even its list.
			assert.deepEqual([...new Set(server.refused)], ['GET /tfs/_apis/connectionData']);
			const refusedBefore = server.refused.length;
			await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
			assert.equal(server.refused.length, refusedBefore, 'nothing is refused once the collection is known');
		});
	});

	test('reads through DefaultCollection, the installer default, with no repository open', async () => {
		const server = createServer({
			installation: installation,
			collections: [defaultCollection],
			tokenCollection: 'DefaultCollection',
		});
		await withManager(server, async (manager, target) => {
			assertRead('getCurrentAccount', await manager.getCurrentAccount({ ...target }));

			const mine = await manager.listPullRequestsPage({ ...target });
			assertRead('listPullRequestsPage (account-wide)', mine);
			assert.ok(mine.items.length > 0, 'the account-wide list reads the collection');

			const issues = await manager.searchIssuesPage({ ...target, org: 'DefaultCollection' });
			assertRead('searchIssuesPage', issues);
			assert.equal(issues.items.length, defaultCollection.workItems.length);
		});
	});

	test('finds the collection when the account comes from an earlier session', async () => {
		const server = createServer({
			installation: installation,
			collections: [defaultCollection],
			tokenCollection: 'DefaultCollection',
		});
		// Stored by an earlier session, so this one reads the collections without looking the account up first.
		await server.runtime.storage.store(`azure:me-token:${installation}:account`, {
			v: 1,
			timestamp: Date.now(),
			data: { id: 'me', name: 'me', username: 'me' },
		});
		await withManager(server, async (manager, target) => {
			const mine = await manager.listPullRequestsPage({ ...target });
			assertRead('listPullRequestsPage (account-wide)', mine);
			assert.ok(mine.items.length > 0, 'the account-wide list reads the collection');
			assert.ok(
				server.refused.includes('GET /tfs/_apis/projectCollections'),
				'the collections were read with the stored account',
			);
		});
	});

	test('every read agrees on the collection of the token, whether the session found it or restored it', async () => {
		const own = azureServerRemote('Default Collection', 'Web/_git/site');
		const other = azureServerRemote('Team', 'Web/_git/site');
		const branchInOther = { key: 'b', owner: 'Team', repo: 'site', project: 'Web', branch: 'feature' };
		for (const { state, stored, remotes } of [
			{ state: 'found through an open repository', stored: false, remotes: [own, other] },
			{ state: 'restored from an earlier session', stored: true, remotes: [other] },
		]) {
			const server = createServer({
				installation: installation,
				collections: [collection],
				tokenCollection: 'Default Collection',
			});
			server.runtime.repositories.getOpenRemotes = () => Promise.resolve(remotes);
			if (stored) {
				await server.runtime.storage.store(`azure:me-token:${installation}:account`, {
					v: 1,
					timestamp: Date.now(),
					data: { id: 'me', name: 'me', username: 'me' },
				});
				await server.runtime.storage.store(`azure:me-token:${installation}:organizations`, {
					v: 1,
					timestamp: Date.now(),
					data: [{ id: 'Default Collection-id', key: 'Default Collection-id', name: 'Default Collection' }],
				});
			}
			await withManager(server, async (manager, target) => {
				assertRead(`${state}: getCurrentAccount`, await manager.getCurrentAccount({ ...target }));

				const branch = await manager.getPullRequestsForBranches({ ...target, targets: [branchInOther] });
				assert.ok(
					branch.warnings.length > 0 && branch.warnings.every(w => w.scope != null),
					`${state}: another collection's refusal stays that repository's: ${JSON.stringify(branch.warnings)}`,
				);

				const mine = await manager.listPullRequestsPage({ ...target });
				assertRead(`${state}: listPullRequestsPage`, mine);
				assert.ok(mine.items.length > 0, `${state}: the account-wide list reads the collection`);
			});
		}
	});

	test('a refused read recovers once the session learns the collection of the token', async () => {
		for (const { learn, tokenCollection, learnCollection } of [
			{ learn: 'an open repository', tokenCollection: 'Default Collection', learnCollection: undefined },
			{ learn: 'a read that names it', tokenCollection: 'Team', learnCollection: 'Team' },
		]) {
			const server = createServer({
				installation: installation,
				collections: [{ ...collection, name: tokenCollection }],
				tokenCollection: tokenCollection,
			});
			let remotes: GitRemote[] = [];
			server.runtime.repositories.getOpenRemotes = () => Promise.resolve(remotes);
			await withManager(server, async (manager, target) => {
				const refused = await manager.listPullRequestsPage({ ...target });
				assert.equal(refused.fetchFailed, true, `${learn}: refused before the collection is known`);

				if (learnCollection == null) {
					remotes = [azureServerRemote(tokenCollection, 'Web/_git/site')];
				} else {
					assertRead(
						`${learn}: searchIssuesPage`,
						await manager.searchIssuesPage({ ...target, org: learnCollection }),
					);
				}

				assertRead(`${learn}: getCurrentAccount`, await manager.getCurrentAccount({ ...target }));
				const mine = await manager.listPullRequestsPage({ ...target });
				assertRead(`${learn}: listPullRequestsPage`, mine);
				assert.ok(mine.items.length > 0, `${learn}: the account-wide list reads the collection`);
			});
		}
	});

	test('reads through the collection of a short remote behind the installation virtual directory', async () => {
		const server = createServer({
			installation: installation,
			collections: [collection],
			tokenCollection: 'Default Collection',
		});
		server.runtime.repositories.getOpenRemotes = () =>
			Promise.resolve([azureServerRemote('tfs', 'Default Collection/_git/site')]);
		await withManager(server, async (manager, target) => {
			assertRead('getCurrentAccount', await manager.getCurrentAccount({ ...target }));
			const mine = await manager.listPullRequestsPage({ ...target });
			assertRead('listPullRequestsPage (account-wide)', mine);
			assert.ok(mine.items.length > 0, 'the account-wide list reads the collection');
		});
	});

	test('reads through the collection a read names, with no repository open', async () => {
		const server = createServer({
			installation: installation,
			collections: [collection],
			tokenCollection: 'Default Collection',
		});
		await withManager(server, async (manager, target) => {
			const issues = await manager.searchIssuesPage({ ...target, org: 'Default Collection' });
			assertRead('searchIssuesPage', issues);
			assert.equal(issues.items.length, collection.workItems.length);

			assertRead(
				'searchPullRequestsPage',
				await manager.searchPullRequestsPage({
					...target,
					org: 'Default Collection',
					criteria: { states: ['all'] },
				}),
			);
		});
	});

	test('names a collection-limited token as a possible cause when no collection it tries accepts the token', async () => {
		const server = createServer({
			installation: installation,
			collections: [{ ...collection, name: 'Team' }],
			tokenCollection: 'Team',
		});
		await withManager(server, async (manager, target) => {
			for (const [name, result] of [
				['getCurrentAccount', await manager.getCurrentAccount({ ...target })],
				['listPullRequestsPage', await manager.listPullRequestsPage({ ...target })],
			] as const) {
				assert.equal(result.fetchFailed, true, name);
				assert.equal(result.warnings.length, 1, name);
				const [warning] = result.warnings;
				assert.equal(warning.kind, 'auth', name);
				assert.match(warning.message, /limited to a collection that couldn't be found/, name);
				assert.match(warning.message, /a token for all accessible organizations/, name);
				assert.match(warning.message, /open a repository from the token's collection/, name);
				assert.doesNotMatch(
					warning.message,
					/server\.test/,
					`${name}: the server address stays out of the message`,
				);
				assert.doesNotMatch(warning.message, /credentials are either invalid or expired/, name);
			}

			assert.ok(
				connectionDataPaths(server).includes('/tfs/DefaultCollection/_apis/connectionData'),
				'the installer default was tried',
			);
		});
	});

	test('an expired token at a collection address keeps its refusal, without trying the other candidates', async () => {
		const server = createServer({
			installation: installation,
			connectionUrl: `${installation}/Default%20Collection`,
			collections: [collection],
			tokenCollection: 'Team',
		});
		server.runtime.repositories.getOpenRemotes = () =>
			Promise.resolve([azureServerRemote('Default Collection', 'Web/_git/site')]);
		await withManager(server, async (manager, target) => {
			const account = await manager.getCurrentAccount({ ...target });
			assert.equal(account.fetchFailed, true);
			assert.match(account.warnings[0]?.message ?? '', /credentials are either invalid or expired/);
			assert.ok(
				!connectionDataPaths(server).some(p => p.endsWith('/DefaultCollection/_apis/connectionData')),
				JSON.stringify(connectionDataPaths(server)),
			);
		});
	});

	test('a token for every collection never looks for a collection to read the account in', async () => {
		const server = createServer({ installation: installation, collections: [collection] });
		await withManager(server, async (manager, target) => {
			assertRead('getCurrentAccount', await manager.getCurrentAccount({ ...target }));
			assert.deepEqual([...new Set(connectionDataPaths(server))], ['/tfs/_apis/connectionData']);

			const mine = await manager.listPullRequestsPage({ ...target });
			assertRead('listPullRequestsPage (account-wide)', mine);
			assert.ok(mine.items.length > 0);
		});
	});

	test('a token limited to the collection the connection addresses reads as before', async () => {
		const server = createServer({
			installation: installation,
			connectionUrl: `${installation}/Default%20Collection`,
			collections: [collection],
			tokenCollection: 'Default Collection',
		});
		await withManager(server, async (manager, target) => {
			assertRead('getCurrentAccount', await manager.getCurrentAccount({ ...target }));
			assertRead('listPullRequestsPage (account-wide)', await manager.listPullRequestsPage({ ...target }));
			assert.deepEqual(server.refused, [], 'nothing is asked above the collection');
		});
	});

	test('a server-level failure other than a refusal stays that failure, without looking for a collection', async () => {
		const server = createServer({
			installation: installation,
			collections: [collection],
			failServerIdentity: true,
		});
		await withManager(server, async (manager, target) => {
			const account = await manager.getCurrentAccount({ ...target });
			assert.equal(account.fetchFailed, true);
			assert.doesNotMatch(JSON.stringify(account.warnings), /limited to a collection that couldn't be found/);
			assert.deepEqual(
				[...new Set(connectionDataPaths(server))],
				['/tfs/_apis/connectionData'],
				'no collection is tried',
			);
		});
	});
});
