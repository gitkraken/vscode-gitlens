import * as assert from 'node:assert/strict';
import { toCloudIntegrationType } from '../authentication/models.js';
import { GitSelfManagedHostIntegrationId, IssuesSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationServiceHooks } from '../context.js';
import type {
	BitbucketServerPullRequestWriteOptions,
	BitbucketServerPullRequestWriteResult,
	BitbucketServerPullRequestWriteScope,
	IntegrationManager,
} from '../index.js';
import { createIntegrationManager } from '../index.js';
import type { FakeRuntime } from './fakeRuntime.js';
import { createFakeRuntime } from './fakeRuntime.js';

export const providerId = GitSelfManagedHostIntegrationId.BitbucketServer;
export const accountId = '42';
export const repositoryId = 7;
export const mainSha = 'a'.repeat(40);
export const featureSha = 'b'.repeat(40);
export const outOfDate = 'com.atlassian.bitbucket.pull.PullRequestOutOfDateException';

type Call = { method: string; url: URL; route: string; body: Record<string, unknown> };
type FakeServer = {
	branches: Map<string, string>;
	pullRequests: Map<number, RawPullRequest>;
	strategies: { id: string; enabled: boolean }[] | undefined;
	mergeability: Record<string, unknown>;
	respond: ((call: Call) => Response | Promise<Response | undefined> | undefined) | undefined;
	failNextMutation: boolean;
};
type RawPullRequest = {
	id: number;
	version: number;
	title: string;
	description?: string;
	state: 'OPEN' | 'DECLINED' | 'MERGED';
	draft?: boolean;
	author: { user: { id: number; name: string } };
	reviewers: { user: { id: number; name: string } }[];
	fromRef: Record<string, unknown>;
	toRef: Record<string, unknown>;
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(body, {
		status: status,
		headers: { 'x-ausername': 'me', 'x-auserid': accountId, ...headers },
	});
}

export function failure(status: number, exceptionName: string | null, extra: Record<string, unknown> = {}): Response {
	return json({ errors: [{ context: null, message: 'refused', exceptionName: exceptionName, ...extra }] }, status);
}

export function ref(
	branch: string,
	sha: string,
	repository = { id: repositoryId, slug: 'web', key: 'PRJ' },
): Record<string, unknown> {
	return {
		id: `refs/heads/${branch}`,
		displayId: branch,
		latestCommit: sha,
		repository: { id: repository.id, slug: repository.slug, project: { key: repository.key } },
	};
}

type WriteAddress = BitbucketServerPullRequestWriteScope & { expectedAccountId: string; repositoryId: number };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WriteAction = DistributiveOmit<BitbucketServerPullRequestWriteOptions, keyof WriteAddress>;
type ServerFixture = {
	manager: IntegrationManager;
	runtime: FakeRuntime;
	server: FakeServer;
	calls: Call[];
	scope: BitbucketServerPullRequestWriteScope;
	add: (pr: Partial<RawPullRequest> & { id: number }) => RawPullRequest;
	mutations: () => Call[];
	write: (action: WriteAction) => Promise<BitbucketServerPullRequestWriteResult>;
};

export function setup(options?: {
	serverVersion?: string;
	baseUrl?: string;
	hooks?: IntegrationServiceHooks;
	expiresIn?: number;
}): ServerFixture {
	const baseUrl = options?.baseUrl ?? 'https://bitbucket.test/context';
	const runtime = createFakeRuntime();
	runtime.account.getAccount = async () => ({ id: 'me' });
	runtime.account.fetchGkApi = async path => {
		const descriptors = [
			{ tokenId: 'connection', provider: toCloudIntegrationType[providerId], type: 'pat', domain: baseUrl },
			{
				tokenId: 'jira-connection',
				provider: toCloudIntegrationType[IssuesSelfManagedHostIntegrationId.JiraServer],
				type: 'pat',
				domain: baseUrl,
			},
		];
		if (path === 'v1/provider-tokens') return Response.json({ data: descriptors });

		const descriptor = descriptors.find(d => path === `v1/provider-tokens/tokens/${d.tokenId}`);
		return descriptor == null
			? Response.json({}, { status: 404 })
			: Response.json({
					data: { ...descriptor, accessToken: 'me-token', expiresIn: options?.expiresIn ?? 3600, scopes: '' },
				});
	};

	const calls: Call[] = [];
	const server: FakeServer = {
		branches: new Map([
			['main', mainSha],
			['feature', featureSha],
		]),
		pullRequests: new Map<number, RawPullRequest>(),
		strategies: [
			{ id: 'no-ff', enabled: true },
			{ id: 'squash', enabled: true },
			{ id: 'ff-only', enabled: false },
		],
		mergeability: { canMerge: true, conflicted: false, outcome: 'CLEAN', vetoes: [] },
		respond: undefined,
		failNextMutation: false,
	};
	const add = (pr: Partial<RawPullRequest> & { id: number }): RawPullRequest => {
		const value: RawPullRequest = {
			version: 3,
			title: 'Original',
			description: 'Body',
			state: 'OPEN',
			draft: false,
			author: { user: { id: 42, name: 'me' } },
			reviewers: [{ user: { id: 5, name: 'reviewer' } }],
			fromRef: ref('feature', featureSha),
			toRef: ref('main', mainSha),
			...pr,
		};
		server.pullRequests.set(value.id, value);
		return value;
	};

	const installation = new URL(baseUrl).pathname.replace(/\/$/, '');
	const repoPath = 'projects/PRJ/repos/web';
	runtime.http.fetch = async (input, init) => {
		const url = new URL(String(input));
		assert.equal(url.origin, new URL(baseUrl).origin);
		assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer me-token');
		const prefix = `${installation}/rest/api/1.0/`;
		const call: Call = {
			method: init?.method ?? 'GET',
			url: url,
			route: url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname,
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
		};
		calls.push(call);
		if (call.route !== 'users') {
			assert.equal(init?.redirect, 'error');
		}

		const custom = await server.respond?.(call);
		if (custom != null) return custom;
		if (call.method !== 'GET' && server.failNextMutation) {
			server.failNextMutation = false;
			applyMutation(call);
			throw new TypeError('fetch failed');
		}

		return applyMutation(call) ?? handleRead(call);
	};

	function handleRead(call: Call): Response {
		const { route, url } = call;
		if (route === 'application-properties') return json({ version: options?.serverVersion ?? '8.19.9' });
		if (route === 'users') return json({ values: [{ id: 42, name: 'me', slug: 'me' }] });
		if (route === repoPath) {
			return json({ id: repositoryId, slug: 'web', name: 'Web', project: { id: 3, key: 'PRJ' } });
		}
		if (route === `${repoPath}/branches/default`) return json({ id: 'refs/heads/main', displayId: 'main' });
		if (route === `${repoPath}/branches`) {
			const filter = url.searchParams.get('filterText') ?? '';
			return json({
				isLastPage: true,
				values: [...server.branches]
					.filter(([name]) => name.includes(filter))
					.map(([name, sha]) => ({ id: `refs/heads/${name}`, displayId: name, latestCommit: sha })),
			});
		}
		if (route === `${repoPath}/settings/pull-requests`) {
			return server.strategies == null
				? failure(401, 'com.atlassian.bitbucket.AuthorisationException')
				: json({ mergeConfig: { defaultStrategy: { id: 'no-ff' }, strategies: server.strategies } });
		}
		if (route === `${repoPath}/pull-requests`) {
			return json({
				values: [...server.pullRequests.values()].filter(pr => pr.state === 'OPEN'),
				isLastPage: true,
			});
		}

		const match = /^projects\/PRJ\/repos\/web\/pull-requests\/(\d+)(\/merge)?$/.exec(route);
		const pr = match == null ? undefined : server.pullRequests.get(Number(match[1]));
		if (pr == null) return failure(404, 'com.atlassian.bitbucket.pull.NoSuchPullRequestException');
		if (match?.[2] != null) return json(server.mergeability);

		return json(pr);
	}

	function applyMutation(call: Call): Response | undefined {
		if (call.method === 'GET') return undefined;

		if (call.route === `${repoPath}/pull-requests` && call.method === 'POST') {
			const body = call.body as { title: string; description?: string; draft?: boolean; fromRef: { id: string } };
			const source = body.fromRef.id.slice('refs/heads/'.length);
			const target = (call.body.toRef as { id: string }).id.slice('refs/heads/'.length);
			const existing = [...server.pullRequests.values()].find(
				pr =>
					pr.state === 'OPEN' && pr.fromRef.id === body.fromRef.id && pr.toRef.id === `refs/heads/${target}`,
			);
			if (existing != null) {
				return failure(409, 'com.atlassian.bitbucket.pull.DuplicatePullRequestException', {
					existingPullRequest: existing,
				});
			}

			const created = add({
				id: Math.max(0, ...server.pullRequests.keys()) + 1,
				version: 0,
				title: body.title,
				description: body.description,
				draft: body.draft === true,
				reviewers: [],
				fromRef: ref(source, server.branches.get(source)!),
				toRef: ref(target, server.branches.get(target)!),
			});
			return json(created, 201);
		}

		const match = /^projects\/PRJ\/repos\/web\/pull-requests\/(\d+)(?:\/(decline|reopen|merge))?$/.exec(call.route);
		const pr = match == null ? undefined : server.pullRequests.get(Number(match[1]));
		if (pr == null) return failure(404, null);

		const version = Number(call.url.searchParams.get('version') ?? call.body.version);
		if (version !== pr.version) return failure(409, outOfDate);

		const next = { ...pr, version: pr.version + 1 };
		switch (match?.[2] ?? call.method) {
			case 'PUT':
				Object.assign(next, {
					title: call.body.title,
					description: call.body.description,
					reviewers: call.body.reviewers ?? [],
				});
				break;
			case 'decline':
				next.state = 'DECLINED';
				break;
			case 'reopen':
				next.state = 'OPEN';
				break;
			case 'merge':
				next.state = 'MERGED';
				break;
			case 'DELETE':
				server.pullRequests.delete(pr.id);
				return new Response(null, { status: 204, headers: { 'x-ausername': 'me' } });
		}
		server.pullRequests.set(pr.id, next);
		return json(next);
	}

	const scope: BitbucketServerPullRequestWriteScope = {
		providerId: providerId,
		connectionId: 'connection',
		baseUrl: baseUrl,
		projectKey: 'PRJ',
		repositorySlug: 'web',
	};
	const manager = createIntegrationManager({ ...runtime, hooks: options?.hooks });
	return {
		manager: manager,
		runtime: runtime,
		server: server,
		calls: calls,
		scope: scope,
		add: add,
		mutations: (): Call[] => calls.filter(c => c.method !== 'GET'),
		write: (action: WriteAction): Promise<BitbucketServerPullRequestWriteResult> =>
			manager.writeBitbucketServerPullRequest({
				...scope,
				expectedAccountId: accountId,
				repositoryId: repositoryId,
				...action,
			}),
	};
}

export async function withServer(
	fn: (fixture: ServerFixture, manager: IntegrationManager) => Promise<void>,
	options?: Parameters<typeof setup>[0],
): Promise<void> {
	const fixture = setup(options);
	try {
		await fixture.manager.refreshConnections();
		await fn(fixture, fixture.manager);
	} finally {
		fixture.manager.dispose();
	}
}
