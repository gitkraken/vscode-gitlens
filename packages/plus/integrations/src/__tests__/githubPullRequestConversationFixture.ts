import * as assert from 'node:assert/strict';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';

export const target = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	pullRequest: { owner: 'Org', repo: 'App', number: 12 },
};
export const disconnected = { ok: false, reason: 'no-connection', mutationDispatched: false, outcome: 'not-sent' };
const reactions = ['THUMBS_UP', 'THUMBS_DOWN', 'LAUGH', 'HOORAY', 'CONFUSED', 'HEART', 'ROCKET', 'EYES'];

function createState(url: string) {
	return {
		calls: 0,
		failReadback: false,
		viewer: { id: 'U1', login: 'Viewer' },
		repository: {
			id: 'R1',
			name: 'App',
			owner: { login: 'Org' },
			viewerPermission: 'WRITE',
			isArchived: false,
			isLocked: false,
			visibility: 'PRIVATE',
		},
		prId: 'PR1',
		locked: false,
		lockReason: null as string | null,
		comment: {
			__typename: 'IssueComment',
			id: 'IC1',
			fullDatabaseId: '9001',
			url: `${url}#issuecomment-9001`,
			body: 'Original',
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-02T00:00:00Z',
			lastEditedAt: null,
			author: { login: 'Viewer' },
			issue: null,
			pullRequest: { id: 'PR1' },
			repository: { id: 'R1' },
			viewerDidAuthor: true,
			viewerCanUpdate: true,
			viewerCanDelete: true,
			viewerCannotUpdateReasons: [] as string[],
		},
		deleted: false,
		mine: new Set<string>(),
		beforeRead: () => {},
	};
}

export interface ConversationFixture {
	manager: ReturnType<typeof createIntegrationManager>;
	state: ReturnType<typeof createState>;
	writes: unknown[];
	dispose(): void;
}

export async function createConversationFixture(origin?: string): Promise<ConversationFixture> {
	const providerId = origin == null ? target.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const domain = origin == null ? 'github.com' : new URL(origin).host;
	const graph = origin == null ? 'https://api.github.com/graphql' : `${origin}/api/graphql`;
	const rest = origin == null ? 'https://api.github.com' : `${origin}/api/v3`;
	const url = `${origin ?? 'https://github.com'}/Org/App/pull/12`;
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	for (const [id, token] of [
		['primary', 'other'],
		['selected', 'chosen'],
	]) {
		await configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: domain,
			baseUrl: origin,
		});
	}

	const manager = createIntegrationManager(runtime);
	const state = createState(url);
	const writes: unknown[] = [];
	function groups(id: string) {
		return {
			viewerCanReact: true,
			reactionGroups: reactions.map(content => ({
				content: content,
				viewerHasReacted: content === 'HEART' && state.mine.has(id),
				reactors: { totalCount: content === 'HEART' ? 1 + Number(state.mine.has(id)) : 0 },
			})),
		};
	}
	function parse(endpoint: unknown, init?: RequestInit) {
		assert.equal(String(endpoint), graph);
		if (origin != null) {
			assert.equal(init?.redirect, 'error');
		}

		assert.ok(typeof init?.body === 'string');
		const message = JSON.parse(init.body) as {
			query: string;
			variables: {
				owner: string;
				repo: string;
				number: number;
				commentId?: string;
				body: string;
				subjectId: string;
				input: { lockReason?: string };
			};
		};
		const login = message.query.startsWith('query WriteViewer');
		assert.equal(new Headers(init.headers).get('authorization'), login ? 'token chosen' : 'Bearer chosen');
		return { ...message, login: login };
	}
	runtime.http.fetch = async (endpoint, init) => {
		state.calls++;
		if (String(endpoint) === `${rest}/repos/Org/App/issues/comments/9001`) {
			assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer chosen');
			assert.equal(init?.redirect, 'error');
			return Response.json({ id: 9001, node_id: 'IC1' });
		}

		const { query, variables, login } = parse(endpoint, init);
		if (login) return Response.json({ data: { viewer: { login: 'Viewer' } } });

		assert.match(query, /^query GetPullRequest/);
		assert.equal(variables.owner, 'Org');
		assert.equal(variables.repo, 'App');
		assert.equal(variables.number, 12);
		state.beforeRead();
		if (state.failReadback && writes.length) return new Response(null, { status: 500 });

		const comment = state.deleted ? null : { ...state.comment, ...groups('IC1') };
		const pullRequest = {
			__typename: 'PullRequest',
			id: state.prId,
			number: 12,
			title: 'QA',
			state: 'OPEN',
			isDraft: false,
			baseRefName: 'main',
			url: url,
			repository: state.repository,
			locked: state.locked,
			activeLockReason: state.lockReason,
			comments: {
				nodes: comment ? [comment] : [],
				totalCount: Number(!state.deleted),
				pageInfo: { hasNextPage: false, endCursor: comment ? 'last' : null },
			},
			...groups(state.prId),
		};
		return Response.json(
			{
				data: {
					viewer: state.viewer,
					repository: { ...state.repository, pullRequest: pullRequest },
					comment: variables.commentId === 'IC1' ? comment : null,
				},
			},
			{ headers: { 'x-oauth-scopes': 'repo' } },
		);
	};
	runtime.http.fetchMutation = async (endpoint, init, intent) => {
		state.calls++;
		const { query, variables } = parse(endpoint, init);
		writes.push(variables);
		assert.equal(intent, 'mutation');
		assert.equal(init.redirect, 'error');
		const subject = { __typename: 'PullRequest', id: state.prId };
		if (query.includes('addComment(')) {
			state.deleted = false;
			state.comment.body = variables.body;
			return Response.json({ data: { addComment: { subject: subject, commentEdge: { node: { id: 'IC1' } } } } });
		}
		if (query.includes('updateIssueComment(')) {
			state.comment.body = variables.body;
			return Response.json({
				data: { updateIssueComment: { issueComment: { id: 'IC1', body: state.comment.body } } },
			});
		}
		if (query.includes('deleteIssueComment(')) {
			state.deleted = true;
			return Response.json({ data: { deleteIssueComment: { clientMutationId: null } } });
		}
		if (query.includes('addReaction(') || query.includes('removeReaction(')) {
			const id = variables.subjectId;
			const add = query.includes('addReaction(');
			if (add) {
				state.mine.add(id);
			} else {
				state.mine.delete(id);
			}
			return Response.json({
				data: {
					[add ? 'addReaction' : 'removeReaction']: {
						subject: id === 'IC1' ? { __typename: 'IssueComment', id: id } : subject,
						reaction: { content: 'HEART', user: { id: state.viewer.id } },
					},
				},
			});
		}

		assert.match(query, /updated: (un)?lockLockable\(/);
		state.locked = query.includes('updated: lockLockable(');
		state.lockReason = variables.input.lockReason ?? null;
		return Response.json({ data: { updated: { subject: subject } } });
	};
	return {
		manager: manager,
		state: state,
		writes: writes,
		dispose: (): void => {
			manager.dispose();
			configured.dispose();
		},
	};
}
