import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { createIntegrationService as createIntegrationManager } from '../integrationService.js';
import type { IssuesIntegration } from '../models/issuesIntegration.js';
import { createFakeRuntime } from './fakeRuntime.js';

type TrackerId = IssuesCloudHostIntegrationId.Linear | IssuesCloudHostIntegrationId.Asana;

async function connect(providerId: TrackerId, domain: string, api: Record<string, unknown>) {
	const manager = createIntegrationManager(createFakeRuntime());
	const integration: IssuesIntegration = await manager.get(providerId);
	(integration as unknown as { _session: ProviderAuthenticationSession })._session = {
		id: 'primary',
		accessToken: 'tok',
		account: { id: 'me', label: 'me' },
		scopes: [],
		cloud: true,
		type: 'oauth',
		domain: domain,
	};
	(integration as unknown as { getProvidersApi: () => Promise<unknown> }).getProvidersApi = () =>
		Promise.resolve(api);
	return manager;
}

const member = (id: string) => ({ id: id, name: id, username: id, email: null, avatarUrl: null, url: null });

function linearIssue(identifier: string, overrides?: Record<string, unknown>) {
	return {
		id: `id-${identifier}`,
		number: identifier,
		title: `Issue ${identifier}`,
		url: `https://linear.app/acme/issue/${identifier}/slug`,
		createdDate: new Date(0),
		updatedDate: new Date(0),
		closedDate: null,
		author: member('a'),
		assignees: [member('viewer-1')],
		labels: [],
		...overrides,
	};
}

type LinearCall = {
	teams?: string[];
	projects?: string[];
	assignees?: string[];
	states?: string[];
	search?: string[];
	cursor?: string;
	sort?: string;
};

async function connectLinear(
	pages: (call: LinearCall) => { values: unknown[]; paging?: { more: boolean; cursor?: string } },
	issues: Record<string, unknown> = {},
) {
	const calls: LinearCall[] = [];
	const lookups: string[] = [];
	const manager = await connect(IssuesCloudHostIntegrationId.Linear, 'linear.app', {
		getLinearOrganization: () =>
			Promise.resolve({ id: 'org-1', key: 'acme', name: 'Acme', url: 'https://linear.app/acme' }),
		getLinearTeamsForCurrentUser: () =>
			Promise.resolve([
				{ id: 'team-1', key: 'ENG', name: 'Engineering', icon: null },
				{ id: 'team-2', key: 'DES', name: 'Design', icon: null },
			]),
		getLinearCurrentUser: () => Promise.resolve(member('viewer-1')),
		getIssue: (_token: unknown, input: { resourceId: string; number: string }) => {
			lookups.push(`${input.resourceId}:${input.number}`);
			const issue = issues[input.number];
			return issue instanceof Error ? Promise.reject(issue) : Promise.resolve(issue);
		},
		getLinearIssues: (_token: unknown, input: LinearCall, options?: { cursor?: string; sort?: string }) => {
			const call = { ...input, cursor: options?.cursor, sort: options?.sort };
			calls.push(call);
			return Promise.resolve(pages(call));
		},
	});
	return { manager: manager, calls: calls, lookups: lookups };
}

suite('IntegrationManager.searchIssuesPage on Linear', () => {
	const providerId = IssuesCloudHostIntegrationId.Linear;

	test('declares text, state and the assigned relationship, and Trello declares no search', async () => {
		const { manager } = await connectLinear(() => ({ values: [] }));
		try {
			const search = manager.getSupportedFilters(providerId).issueSearch;
			assert.deepEqual(search.relationships, ['assigned']);
			assert.equal(search.text && search.states, true);
			assert.equal(search.labels || search.milestone || search.updatedAfter || search.createdAfter, false);
			assert.ok(search.sorts.includes('updated:desc'));

			assert.deepEqual(
				manager.getSupportedFilters(IssuesCloudHostIntegrationId.Trello).issueSearch.relationships,
				[],
			);
			const trello = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Trello,
				criteria: { text: 'login' },
			});
			assert.equal(trello.fetchFailed, true);
			assert.deepEqual(trello.items, []);
		} finally {
			manager.dispose();
		}
	});

	test('every term must match, over the selected teams only, by team id, key or name', async () => {
		const { manager, calls } = await connectLinear(() => ({ values: [linearIssue('ENG-900')] }));
		try {
			const byKey = await manager.searchIssuesPage({
				providerId: providerId,
				repos: [{ namespace: 'acme', name: 'ENG' }],
				criteria: { text: '  login   crash ', state: 'all' },
			});
			const byId = await manager.searchIssuesPage({
				providerId: providerId,
				org: 'Acme',
				repos: [{ namespace: 'org-1', name: 'team-2' }],
				criteria: { text: 'login', relationships: ['assigned'], state: 'closed' },
				linearProjects: ['p2', 'p1'],
			});

			assert.notEqual(byKey.fetchFailed, true, JSON.stringify(byKey.warnings));
			assert.notEqual(byId.fetchFailed, true, JSON.stringify(byId.warnings));
			assert.deepEqual(
				byKey.items.map(i => i.id),
				['ENG-900'],
			);
			assert.deepEqual(calls[0].teams, ['team-1']);
			assert.deepEqual(calls[0].search, ['login', 'crash']);
			assert.equal(calls[0].assignees, undefined);
			assert.equal(calls[0].sort, 'updated:desc');
			assert.equal(calls[0].states?.length, 2);
			assert.deepEqual(calls[1].teams, ['team-2']);

			await manager.searchIssuesPage({
				providerId: providerId,
				repos: [{ namespace: 'Acme', name: 'Engineering' }],
				criteria: { text: 'login' },
			});
			assert.deepEqual(calls[2].teams, ['team-1']);
			assert.deepEqual(calls[1].projects, ['p1', 'p2']);
			assert.deepEqual(calls[1].assignees, ['viewer-1']);
			assert.equal(calls[1].states?.length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('no scope searches every discovered team, and another workspace or team sends nothing', async () => {
		const { manager, calls } = await connectLinear(() => ({ values: [] }));
		try {
			const options = { providerId: providerId, criteria: { text: 'login' } } as const;
			await manager.searchIssuesPage(options);
			assert.deepEqual(calls[0].teams, ['team-1', 'team-2']);

			for (const scope of [
				{ org: 'other' },
				{ repos: [{ namespace: 'other', name: 'ENG' }] },
				{ repos: [{ namespace: 'acme', name: 'NOPE' }] },
			]) {
				const result = await manager.searchIssuesPage({ ...options, ...scope });
				assert.deepEqual(result.items, []);
				assert.notEqual(result.fetchFailed, true, JSON.stringify(result.warnings));
				assert.equal(result.hasMore, false);
			}
			assert.equal(calls.length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('an identifier is read exactly, served first and never repeated by a later page', async () => {
		const { manager, calls, lookups } = await connectLinear(
			call =>
				call.cursor == null
					? { values: [linearIssue('ENG-1'), linearIssue('ENG-7')], paging: { more: true, cursor: 'c2' } }
					: { values: [linearIssue('ENG-7'), linearIssue('ENG-2')] },
			{ 'ENG-7': linearIssue('ENG-7'), 'DES-3': linearIssue('DES-3') },
		);
		try {
			const options = {
				providerId: providerId,
				repos: [{ namespace: 'acme', name: 'ENG' }],
				criteria: { text: 'ENG-7' },
			};
			const first = await manager.searchIssuesPage(options);
			assert.deepEqual(
				first.items.map(i => i.id),
				['ENG-7', 'ENG-1'],
			);
			assert.equal(first.hasMore, true);
			const second = await manager.searchIssuesPage({ ...options, cursor: first.cursor });
			assert.deepEqual(
				second.items.map(i => i.id),
				['ENG-2'],
			);
			assert.equal(second.hasMore, false);
			assert.deepEqual(lookups, ['org-1:ENG-7']);
			assert.deepEqual(calls[0].search, ['ENG-7']);
			assert.equal(calls[1].cursor, 'c2');

			const otherTeam = await manager.searchIssuesPage({ ...options, criteria: { text: 'DES-3' } });
			assert.ok(!otherTeam.items.some(i => i.id === 'DES-3'));

			const refused = await manager.searchIssuesPage({
				...options,
				criteria: { text: 'other' },
				cursor: first.cursor,
			});
			assert.equal(refused.fetchFailed, true);
			assert.deepEqual(refused.items, []);
		} finally {
			manager.dispose();
		}
	});

	test('an issue URL of this workspace is a point read only, within the state asked for', async () => {
		const { manager, calls, lookups } = await connectLinear(() => ({ values: [] }), {
			'ENG-7': linearIssue('ENG-7'),
		});
		try {
			const url = 'https://linear.app/acme/issue/ENG-7/some-title';
			const open = await manager.searchIssuesPage({ providerId: providerId, criteria: { text: url } });
			assert.deepEqual(
				open.items.map(i => i.id),
				['ENG-7'],
			);
			const closed = await manager.searchIssuesPage({
				providerId: providerId,
				criteria: { text: url, state: 'closed' },
			});
			assert.deepEqual(closed.items, []);
			assert.deepEqual(lookups, ['org-1:ENG-7', 'org-1:ENG-7']);
			assert.equal(calls.length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('a failed identifier read keeps the text results and stays reported on later pages', async () => {
		const { manager } = await connectLinear(
			call =>
				call.cursor == null
					? { values: [linearIssue('ENG-1')], paging: { more: true, cursor: 'c2' } }
					: { values: [linearIssue('ENG-2')] },
			{ 'ENG-7': new Error('503 Service Unavailable') },
		);
		try {
			const options = { providerId: providerId, criteria: { text: 'ENG-7' } };
			const first = await manager.searchIssuesPage(options);
			assert.deepEqual(
				first.items.map(i => i.id),
				['ENG-1'],
			);
			assert.equal(first.fetchFailed, true);
			assert.ok(first.warnings.length > 0);

			const second = await manager.searchIssuesPage({ ...options, cursor: first.cursor });
			assert.deepEqual(
				second.items.map(i => i.id),
				['ENG-2'],
			);
			assert.equal(second.fetchFailed, true);

			const missing = await manager.searchIssuesPage({ providerId: providerId, criteria: { text: 'ENG-8' } });
			assert.notEqual(missing.fetchFailed, true, JSON.stringify(missing.warnings));
			assert.deepEqual(missing.warnings, []);
		} finally {
			manager.dispose();
		}
	});

	test('an identifier read survives a failed text search, as an incomplete page with no cursor', async () => {
		const { manager } = await connectLinear(
			() => {
				throw new Error('ETIMEDOUT');
			},
			{ 'ENG-7': linearIssue('ENG-7', { title: 'Login crash' }) },
		);
		try {
			const result = await manager.searchIssuesPage({ providerId: providerId, criteria: { text: 'ENG-7' } });
			assert.deepEqual(
				result.items.map(i => [i.id, i.title]),
				[['ENG-7', 'Login crash']],
			);
			assert.equal(result.fetchFailed, true);
			assert.ok(result.warnings.length > 0);
			assert.equal(result.hasMore, false);
			assert.equal(result.cursor, undefined);

			const noExact = await manager.searchIssuesPage({ providerId: providerId, criteria: { text: 'ENG-8' } });
			assert.equal(noExact.fetchFailed, true);
			assert.deepEqual(noExact.items, []);
		} finally {
			manager.dispose();
		}
	});

	test('Linear Projects are refused on another tracker', async () => {
		const { manager } = await connectLinear(() => ({ values: [] }));
		try {
			const result = await manager.searchIssuesPage({
				providerId: IssuesCloudHostIntegrationId.Jira,
				criteria: { text: 'login' },
				linearProjects: ['p1'],
			});
			assert.equal(result.fetchFailed, true);
			assert.match(result.warnings[0].message, /Linear Project/);
		} finally {
			manager.dispose();
		}
	});
});

function asanaTask(id: string, created: number | null, overrides?: Record<string, unknown>) {
	return {
		id: id,
		number: id,
		title: `Task ${id}`,
		url: `https://app.asana.com/0/0/${id}`,
		createdDate: created != null ? new Date(created) : null,
		updatedDate: new Date(0),
		closedDate: null,
		description: null,
		author: null,
		assignees: [member('me-1')],
		labels: [],
		repository: null,
		project: null,
		projectMemberships: [],
		state: null,
		workspaceId: 'w1',
		...overrides,
	};
}

type AsanaCall = {
	workspaceId: string;
	text: string;
	projectIds?: string[];
	assigneeIds?: string[];
	completed?: boolean;
	createdAfter?: string;
};

async function connectAsana(
	search: (call: AsanaCall, index: number) => { data: unknown[]; isFullPage: boolean },
	tasks: Record<string, unknown> = {},
	workspacePages = 1,
) {
	const calls: AsanaCall[] = [];
	const projectReads: string[] = [];
	const paged = (values: unknown[]) => Promise.resolve({ values: values, paging: { cursor: '{}', more: false } });
	const manager = await connect(IssuesCloudHostIntegrationId.Asana, 'app.asana.com', {
		getAsanaCurrentUser: () => Promise.resolve(member('me-1')),
		getAsanaWorkspacesForCurrentUser: (_token: unknown, options?: { cursor?: string }) => {
			const page = Number(options?.cursor ?? 0);
			return Promise.resolve({
				values:
					page === 0
						? [
								{ id: 'w1', name: 'One' },
								{ id: 'w2', name: 'Two' },
							]
						: [],
				paging:
					page + 1 < workspacePages
						? { cursor: String(page + 1), more: true }
						: { cursor: '{}', more: false },
			});
		},
		getAsanaProjectsForWorkspace: (_token: unknown, workspaceId: string) => {
			projectReads.push(workspaceId);
			return paged(
				workspaceId === 'w1'
					? [
							{ id: '501', name: 'Roadmap' },
							{ id: '502', name: 'Sprint' },
						]
					: [],
			);
		},
		getAsanaIssue: (_token: unknown, taskId: string) => {
			const task = tasks[taskId];
			return task instanceof Error ? Promise.reject(task) : Promise.resolve(task);
		},
		searchAsanaIssuesForWorkspace: (_token: unknown, input: AsanaCall) => {
			calls.push(input);
			return Promise.resolve(search(input, calls.length - 1));
		},
	});
	return { manager: manager, calls: calls, projectReads: projectReads };
}

const fullPage = (first: number, created: (index: number) => number) =>
	Array.from({ length: 100 }, (_, i) => asanaTask(String(first + i), created(i)));

suite('IntegrationManager.searchIssuesPage on Asana', () => {
	const providerId = IssuesCloudHostIntegrationId.Asana;

	test('declares no order, and refuses a search without text or with a sort', async () => {
		const { manager, calls } = await connectAsana(() => ({ data: [], isFullPage: false }));
		try {
			const search = manager.getSupportedFilters(providerId).issueSearch;
			assert.deepEqual(search.relationships, ['assigned']);
			assert.deepEqual(search.sorts, []);
			assert.equal(search.text && search.states, true);

			for (const criteria of [{}, { text: '  ' }, { text: 'login', sort: 'created:asc' as const }]) {
				const result = await manager.searchIssuesPage({ providerId: providerId, criteria: criteria });
				assert.equal(result.fetchFailed, true);
				assert.deepEqual(result.items, []);
			}
			assert.equal(calls.length, 0);
		} finally {
			manager.dispose();
		}
	});

	test('no scope walks every workspace of the connection, and a refused one keeps the others', async () => {
		const { manager, calls } = await connectAsana(call => {
			if (call.workspaceId === 'w1') throw Object.assign(new Error('Payment Required'), { status: 402 });

			return { data: [asanaTask('9', 5, { workspaceId: 'w2' })], isFullPage: false };
		});
		try {
			const result = await manager.searchIssuesPage({
				providerId: providerId,
				criteria: { text: 'login', relationships: ['assigned'], state: 'closed' },
			});
			assert.deepEqual(
				result.items.map(i => i.id),
				['9'],
			);
			assert.equal(result.items[0].project?.resourceId, 'w2');
			assert.equal(result.fetchFailed, true);
			assert.equal(result.hasMore, false);
			assert.ok(result.warnings.length > 0);
			assert.deepEqual(
				calls.map(c => [c.workspaceId, c.text, c.assigneeIds, c.completed]),
				[
					['w1', 'login', ['me-1'], true],
					['w2', 'login', ['me-1'], true],
				],
			);
		} finally {
			manager.dispose();
		}
	});

	test('a workspace that failed stays named on the pages read after it', async () => {
		const first = fullPage(1000, i => 1000 + i).map(task => ({ ...task, workspaceId: 'w2' }));
		const { manager } = await connectAsana((call, index) => {
			if (call.workspaceId === 'w1') throw Object.assign(new Error('Payment Required'), { status: 402 });

			return index === 1
				? { data: first, isFullPage: true }
				: { data: [asanaTask('5000', 9000, { workspaceId: 'w2' })], isFullPage: false };
		});
		try {
			const options = { providerId: providerId, criteria: { text: 'login' } };
			const one = await manager.searchIssuesPage(options);
			assert.equal(one.items.length, 100);
			assert.equal(one.hasMore, true);
			const two = await manager.searchIssuesPage({ ...options, cursor: one.cursor });
			assert.deepEqual(
				two.items.map(i => i.id),
				['5000'],
			);
			for (const page of [one, two]) {
				assert.equal(page.fetchFailed, true);
				assert.ok(page.warnings.some(w => w.scope?.resourceId === 'w1'));
			}
			assert.doesNotMatch(one.cursor ?? '', /Payment|402/);
		} finally {
			manager.dispose();
		}
	});

	test('a refusal of the only workspace fails the read', async () => {
		const { manager } = await connectAsana(() => {
			throw Object.assign(new Error('Payment Required'), { status: 402 });
		});
		try {
			const result = await manager.searchIssuesPage({
				providerId: providerId,
				org: 'w1',
				criteria: { text: 'login' },
			});
			assert.equal(result.fetchFailed, true);
			assert.deepEqual(result.items, []);
			assert.ok(result.warnings.length > 0);
		} finally {
			manager.dispose();
		}
	});

	test('a workspace or project outside discovery is never searched, and a project scope is sent', async () => {
		const placedInRoadmap = asanaTask('1', 1, {
			projectMemberships: [{ project: { id: '501', name: 'Roadmap' }, section: null }],
		});
		const { manager, calls, projectReads } = await connectAsana(call => ({
			data: call.projectIds?.includes('501') ? [placedInRoadmap] : [],
			isFullPage: false,
		}));
		try {
			const options = { providerId: providerId, criteria: { text: 'login', state: 'all' } } as const;
			for (const scope of [{ org: 'w9' }, { repos: [{ namespace: 'w1', name: '999' }] }]) {
				const result = await manager.searchIssuesPage({ ...options, ...scope });
				assert.deepEqual(result.items, []);
				assert.notEqual(result.fetchFailed, true, JSON.stringify(result.warnings));
			}
			assert.equal(calls.length, 0);

			const result = await manager.searchIssuesPage({ ...options, repos: [{ namespace: 'w1', name: '501' }] });
			assert.deepEqual(calls, [{ workspaceId: 'w1', text: 'login', projectIds: ['501'] }]);
			assert.deepEqual(projectReads, ['w1', 'w1']);
			assert.deepEqual(
				result.items.map(i => [i.id, i.project?.id]),
				[['1', '501']],
			);
		} finally {
			manager.dispose();
		}
	});

	test('a project scope keeps a subtask that only inherits the project, under its own project and section', async () => {
		const inheritsRoadmap = asanaTask('2', 2, {
			project: { id: '777', name: 'Elsewhere' },
			state: { id: 's-e', name: 'Backlog', color: null },
			projectMemberships: [
				{ project: { id: '777', name: 'Elsewhere' }, section: { id: 's-e', name: 'Backlog' } },
			],
		});
		const { manager } = await connectAsana(call => ({
			data: call.projectIds?.includes('501') ? [inheritsRoadmap] : [],
			isFullPage: false,
		}));
		try {
			const result = await manager.searchIssuesPage({
				providerId: providerId,
				repos: [{ namespace: 'w1', name: '501' }],
				criteria: { text: 'login' },
			});
			assert.deepEqual(
				result.items.map(i => [i.id, i.project?.id, i.providerState?.name]),
				[['2', '777', 'Backlog']],
			);
		} finally {
			manager.dispose();
		}
	});

	test('a task in several projects reports its section in the project the search asked for', async () => {
		const multiHomed = (id: string) =>
			asanaTask(id, 1, {
				project: { id: '502', name: 'Sprint' },
				state: { id: 's-a', name: 'Doing', color: null },
				projectMemberships: [
					{ project: { id: '502', name: 'Sprint' }, section: { id: 's-a', name: 'Doing' } },
					{ project: { id: '501', name: 'Roadmap' }, section: { id: 's-b', name: 'Review' } },
				],
			});
		const { manager } = await connectAsana(() => ({ data: [multiHomed('43')], isFullPage: false }), {
			'42': multiHomed('42'),
		});
		try {
			const result = await manager.searchIssuesPage({
				providerId: providerId,
				repos: [{ namespace: 'w1', name: '501' }],
				criteria: { text: '42' },
			});
			assert.notEqual(result.fetchFailed, true, JSON.stringify(result.warnings));
			assert.deepEqual(
				result.items.map(i => [i.id, i.project?.id, i.providerState?.name]),
				[
					['42', '501', 'Review'],
					['43', '501', 'Review'],
				],
			);
		} finally {
			manager.dispose();
		}
	});

	test('a full page continues a millisecond before its last task and drops what it already served', async () => {
		const first = fullPage(1000, i => (i < 98 ? 1000 + i : 5000));
		const { manager, calls } = await connectAsana((_call, index) =>
			index === 0
				? { data: first, isFullPage: true }
				: { data: [first[98], first[99], asanaTask('2000', 5000), asanaTask('2001', 6000)], isFullPage: false },
		);
		try {
			const options = { providerId: providerId, org: 'w1', criteria: { text: 'login' } };
			const one = await manager.searchIssuesPage(options);
			assert.equal(one.items.length, 100);
			assert.equal(one.hasMore, true);
			assert.notEqual(one.page.truncated, true);

			const two = await manager.searchIssuesPage({ ...options, cursor: one.cursor });
			assert.deepEqual(
				two.items.map(i => i.id),
				['2000', '2001'],
			);
			assert.equal(two.hasMore, false);
			assert.notEqual(two.page.truncated, true);
			assert.deepEqual(two.warnings, []);
			assert.equal(calls[1].createdAfter, new Date(4999).toISOString());
		} finally {
			manager.dispose();
		}
	});

	test('a full page that cannot move its bound ends the workspace as incomplete, with no cursor', async () => {
		for (const second of [fullPage(1000, () => 5000), [asanaTask('1', null), ...fullPage(3000, () => 7000)]]) {
			const { manager } = await connectAsana((_call, index) =>
				index === 0
					? { data: fullPage(1000, () => 5000), isFullPage: true }
					: { data: second, isFullPage: true },
			);
			try {
				const options = { providerId: providerId, org: 'w1', criteria: { text: 'login' } };
				const one = await manager.searchIssuesPage(options);
				assert.equal(one.hasMore, true);
				const two = await manager.searchIssuesPage({ ...options, cursor: one.cursor });
				assert.equal(two.hasMore, false);
				assert.equal(two.cursor, undefined);
				assert.equal(two.page.truncated, true);
				assert.ok(two.warnings.some(w => w.omission?.kind === 'pagination-incomplete'));
				assert.ok(!two.items.some(i => i.id === '1000'), 'a task already served is not repeated');
			} finally {
				manager.dispose();
			}
		}
	});

	test('a task gid or URL is read exactly, and never from a workspace outside the scope', async () => {
		const { manager, calls } = await connectAsana(() => ({ data: [asanaTask('42', 1)], isFullPage: false }), {
			'42': asanaTask('42', 1),
			'77': asanaTask('77', 1, { workspaceId: 'w9' }),
		});
		try {
			const read = (text: string, org?: string) =>
				manager.searchIssuesPage({ providerId: providerId, org: org, criteria: { text: text } });

			const byUrl = await read('https://app.asana.com/0/501/42/f');
			assert.deepEqual(
				byUrl.items.map(i => i.id),
				['42'],
			);
			assert.equal(calls.length, 0);

			assert.deepEqual((await read('https://app.asana.com/0/0/77')).items, []);
			assert.deepEqual((await read('https://app.asana.com/0/0/42', 'w2')).items, []);
			assert.equal(calls.length, 0);

			const byGid = await read('42', 'w1');
			assert.deepEqual(
				byGid.items.map(i => i.id),
				['42'],
			);
			assert.equal(calls.length, 1);
		} finally {
			manager.dispose();
		}
	});

	test('a failed gid read keeps the text results and reports the read as failed', async () => {
		const { manager } = await connectAsana(() => ({ data: [asanaTask('9', 1)], isFullPage: false }), {
			'42': new Error('504 Gateway Timeout'),
		});
		try {
			const result = await manager.searchIssuesPage({
				providerId: providerId,
				org: 'w1',
				criteria: { text: '42' },
			});
			assert.deepEqual(
				result.items.map(i => i.id),
				['9'],
			);
			assert.equal(result.fetchFailed, true);
			assert.ok(result.warnings.length > 0);

			const missing = await manager.searchIssuesPage({
				providerId: providerId,
				org: 'w1',
				criteria: { text: '43' },
			});
			assert.notEqual(missing.fetchFailed, true, JSON.stringify(missing.warnings));
			assert.deepEqual(missing.warnings, []);
		} finally {
			manager.dispose();
		}
	});

	test('an unscoped search over a workspace list cut short keeps its rows and says it is incomplete', async () => {
		const { manager } = await connectAsana(
			call => ({ data: [asanaTask(call.workspaceId === 'w1' ? '1' : '2', 1)], isFullPage: false }),
			{},
			50,
		);
		try {
			const options = { providerId: providerId, criteria: { text: 'login' } };
			const one = await manager.searchIssuesPage(options);
			const two = await manager.searchIssuesPage({ ...options, cursor: one.cursor });
			assert.deepEqual(
				[...one.items, ...two.items].map(i => i.id),
				['1', '2'],
			);
			for (const page of [one, two]) {
				assert.ok(page.warnings.some(w => w.omission?.kind === 'pagination-incomplete'));
			}
			assert.equal(two.hasMore, false);
			assert.equal(two.page.truncated, true);
		} finally {
			manager.dispose();
		}
	});
});
