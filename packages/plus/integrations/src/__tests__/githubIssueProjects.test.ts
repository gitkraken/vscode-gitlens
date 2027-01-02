import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type {
	GitHubIssueProjectFieldWriteOptions,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
} from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	owner: 'org',
	repo: 'repo',
};
const todo = { id: 'todo-id', name: 'Todo' };
const progress = { id: 'next-id', name: 'In Progress' };
type ContentType = 'Issue' | 'PullRequest';

function projectSuite(name: string, run: (contentType: ContentType) => void): void {
	for (const contentType of ['Issue', 'PullRequest'] as const) {
		suite(`GitHub ${contentType} project ${name}`, () => run(contentType));
	}
}

async function fixture(contentType: ContentType, origin?: string) {
	const providerId = origin == null ? scope.providerId : GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	const web = origin ?? 'https://github.com';
	const isPullRequest = contentType === 'PullRequest';
	const target = {
		...scope,
		providerId: providerId,
		domain: origin,
		expectedNodeId: isPullRequest ? 'PR_42' : 'I_42',
		number: 42,
	};
	const itemTarget = { ...target, projectOwner: 'org', projectId: 'P1', itemId: 'T1' };
	const otherType: ContentType = isPullRequest ? 'Issue' : 'PullRequest';
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = async (id: string, token: string) =>
		configured.storeSession(providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: new URL(web).host,
			baseUrl: origin,
		});
	await store('primary', 'primary-token');
	await store(scope.connectionId, 'selected-token');
	const repository = {
		id: 'R_12',
		name: 'Repo',
		owner: { login: 'Org' },
		isArchived: false,
		isLocked: false,
		isDisabled: false,
		hasIssuesEnabled: true,
	};
	const state = {
		login: 'Viewer',
		repository: repository,
		listType: contentType,
		content: {
			__typename: contentType,
			id: target.expectedNodeId,
			number: target.number,
			url: `${web}/Org/Repo/${isPullRequest ? 'pull' : 'issues'}/42`,
			title: 'Title',
			body: 'Body',
			state: 'OPEN',
			repository: { id: repository.id, name: repository.name, owner: repository.owner },
		},
		scope: 'repo, project',
		membershipReadError: '',
		membershipScopeErrorPath: [] as string[],
		afterMembershipWrite: () => {},
		lose: false,
		ignore: false,
		viewerId: 'V1',
		secondViewer: 'V1',
		paginate: false,
		hidden: false,
	};
	const project = {
		id: 'P1',
		number: 1,
		title: 'Roadmap',
		owner: { id: 'O1', login: 'org' },
		url: `${web}/orgs/org/projects/1`,
		closed: false,
		viewerCanUpdate: true,
	};
	const sibling = { id: 'S', isArchived: false, project: { ...project, id: 'P2' } };
	const items = [sibling];
	const status = {
		contentType: contentType,
		contentId: target.expectedNodeId,
		repositoryId: repository.id,
		project: project,
		viewerId: 'V1',
		field: {
			__typename: 'ProjectV2SingleSelectField',
			id: 'F1',
			name: 'Status',
			isIssueField: false,
			project: { id: project.id },
			options: [todo, progress, { id: 'custom', name: '  En revisión 🧪  ' }],
		},
		current: todo.id as string | null,
		error: '',
		scopeErrorPath: [] as string[],
		afterWrite: () => {},
	};
	const common = { __typename: 'ProjectV2Field', project: { id: project.id }, isIssueField: false };
	const choices = [todo, progress];
	const fields = {
		contentType: contentType,
		nodes: [
			{ ...common, id: 'points', name: 'Points', dataType: 'NUMBER' },
			{ ...common, id: 'notes', name: 'Notes', dataType: 'TEXT' },
			{ ...common, id: 'due', name: 'Due', dataType: 'DATE' },
			{
				...common,
				id: 'priority',
				name: 'Priority',
				dataType: 'SINGLE_SELECT',
				__typename: 'ProjectV2SingleSelectField',
				options: choices,
			},
			{
				...common,
				id: 'tags',
				name: 'Tags',
				dataType: 'MULTI_SELECT',
				__typename: 'ProjectV2MultiSelectField',
				multiSelectOptions: choices,
			},
			{
				...common,
				id: 'sprint',
				name: 'Sprint',
				dataType: 'ITERATION',
				__typename: 'ProjectV2IterationField',
				configuration: { iterations: [progress], completedIterations: [todo] },
			},
			{ ...status.field, dataType: 'SINGLE_SELECT' },
			{ ...common, id: 'mirror', name: 'Mirrored', dataType: 'TEXT', isIssueField: true },
			{ ...common, id: 'title', name: 'Title', dataType: 'TITLE' },
		],
		values: [] as Record<string, unknown>[],
		onRead: () => {},
	};
	const page = <T>(nodes: T[]) => ({
		totalCount: nodes.length,
		nodes: nodes,
		pageInfo: { hasNextPage: false, endCursor: null },
	});
	runtime.http.fetch = async (_url, init) => {
		assert.ok(typeof init?.body === 'string');
		const { query, variables } = JSON.parse(init.body) as {
			query: string;
			variables: {
				after?: string;
				itemId?: string;
				input: {
					projectId: string;
					itemId?: string;
					fieldId?: string;
					contentId?: string;
					value?: { singleSelectOptionId: string };
				};
			};
		};
		const viewer = { id: state.viewerId, login: state.login };
		const respond = (data: unknown) =>
			Response.json({ data: data }, { headers: { 'X-OAuth-Scopes': state.scope } });
		if (query.includes('query WriteViewer')) return respond({ viewer: viewer });
		if (query.includes('query PullRequestProjectTarget')) {
			assert.ok(isPullRequest);
			assert.match(query, /followRenames:false/);
			assert.deepEqual(variables, { owner: target.owner, repo: target.repo, number: target.number });
			return respond({ repository: { ...repository, pullRequest: state.content } });
		}
		if (query.includes('query IssueWriteTarget') || query.includes('query IssueByNumber')) {
			assert.ok(!isPullRequest);
			return respond({ repository: { ...repository, issue: state.content }, node: state.content });
		}
		if (query.includes('query IssueProjects')) {
			if (state.membershipReadError) {
				return Response.json({
					errors: [{ type: state.membershipReadError, message: 'Cannot read memberships' }],
				});
			}
			return respond({
				viewer: viewer,
				node: { __typename: state.listType, id: state.content.id, projectItems: page(items) },
			});
		}
		if (query.includes('query OwnerProjects')) {
			if (state.paginate) {
				const next = variables.after === 'next';
				return respond({
					viewer: next ? { ...viewer, id: state.secondViewer } : viewer,
					repositoryOwner: {
						login: 'org',
						projectsV2: {
							totalCount: 2,
							nodes: [next ? project : sibling.project],
							pageInfo: { hasNextPage: !next, endCursor: next ? null : 'next' },
						},
					},
				});
			}
			return respond({
				viewer: viewer,
				repositoryOwner: { login: 'org', projectsV2: page(state.hidden ? [] : [project]) },
			});
		}

		if (query.includes('query ProjectFieldSchema')) {
			return respond({
				field: { fields: [{ name: 'dataType' }] },
				value: { possibleTypes: [{ name: 'ProjectV2ItemFieldSingleSelectValue' }] },
			});
		}
		if (query.includes('query ProjectItemFields')) {
			assert.equal(variables.itemId, 'T1');
			fields.onRead();
			if (status.error) return Response.json({ errors: [{ type: status.error, message: 'Cannot read fields' }] });

			return respond({
				viewer: { ...viewer, id: status.viewerId },
				node: {
					...items[1],
					content: {
						__typename: fields.contentType,
						id: status.contentId,
						repository: { id: status.repositoryId },
					},
					project: { ...status.project, fields: page(fields.nodes) },
					fieldValues: page(fields.values),
				},
			});
		}

		if (query.includes('query ProjectItemStatus')) {
			assert.equal(variables.itemId, 'T1');
			if (status.error) return Response.json({ errors: [{ type: status.error, message: 'Cannot read Status' }] });

			return respond({
				viewer: { ...viewer, id: status.viewerId },
				node: {
					...items[1],
					content: {
						__typename: status.contentType,
						id: status.contentId,
						repository: { id: status.repositoryId },
					},
					project: { ...status.project, field: status.field },
					fieldValueByName:
						status.current === null ? null : { optionId: status.current, field: { id: status.field.id } },
				},
			});
		}

		assert.equal(init.redirect, 'error');
		assert.equal(variables.input.projectId, 'P1');
		if (query.includes('ProjectV2ItemFieldValue')) {
			if (status.scopeErrorPath.length) {
				return Response.json({
					errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'project', path: status.scopeErrorPath }],
				});
			}

			if (!state.ignore && variables.input.fieldId === 'F1') {
				status.current = variables.input.value?.singleSelectOptionId ?? null;
			}
			status.afterWrite();
			if (state.lose) throw new Error('lost response');

			return respond({ result: { projectV2Item: { id: 'T1', project: { id: 'P1' } } } });
		}

		if (state.membershipScopeErrorPath.length) {
			return Response.json({
				errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'project', path: state.membershipScopeErrorPath }],
			});
		}

		if (query.includes('mutation AddProjectV2ItemById')) {
			assert.equal(variables.input.contentId, target.expectedNodeId);
			if (!state.ignore) {
				items.push({ id: 'T1', project: project, isArchived: false });
			}
		} else {
			assert.equal(variables.input.itemId, 'T1');
			if (query.includes('mutation DeleteProjectV2Item')) {
				items.pop();
				state.afterMembershipWrite();
				return respond({ result: { deletedItemId: 'T1' } });
			}

			items[1].isArchived = query.includes('mutation ArchiveProjectV2Item');
		}
		state.afterMembershipWrite();
		if (state.lose) throw new Error('lost response');

		return respond({ result: { item: { id: 'T1' } } });
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager(runtime);
	return {
		list: (isPullRequest ? manager.listGitHubPullRequestProjects : manager.listGitHubIssueProjects).bind(manager),
		resolve: (isPullRequest ? manager.resolveGitHubPullRequestProject : manager.resolveGitHubIssueProject).bind(
			manager,
		),
		write: (isPullRequest ? manager.writeGitHubPullRequestProject : manager.writeGitHubIssueProject).bind(manager),
		resolveStatus: (isPullRequest
			? manager.resolveGitHubPullRequestProjectStatus
			: manager.resolveGitHubIssueProjectStatus
		).bind(manager),
		writeStatus: (isPullRequest
			? manager.writeGitHubPullRequestProjectStatus
			: manager.writeGitHubIssueProjectStatus
		).bind(manager),
		resolveFields: (isPullRequest
			? manager.resolveGitHubPullRequestProjectFields
			: manager.resolveGitHubIssueProjectFields
		).bind(manager),
		writeField: (isPullRequest
			? manager.writeGitHubPullRequestProjectField
			: manager.writeGitHubIssueProjectField
		).bind(manager),
		target: target,
		itemTarget: itemTarget,
		otherType: otherType,
		status: status,
		fields: fields,
		requests: requests,
		state: state,
		project: project,
		items: items,
		mutations: () => requests.filter(r => r.intent === 'mutation'),
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

projectSuite('on Enterprise Server', contentType => {
	test('requires the approved origin and verifies the new Status with the selected credential', async () => {
		const origin = 'https://ghes.example.org:8443';
		const ctx = await fixture(contentType, origin);
		try {
			ctx.items.push({ id: 'T1', project: ctx.project, isArchived: false });
			const read = await ctx.resolveStatus({ ...ctx.itemTarget, forWrite: true });
			assert.ok(read.ok);
			assert.equal(read.installationOrigin, origin);
			const write = {
				...ctx.itemTarget,
				expectedRepositoryNodeId: read.repositoryNodeId,
				expectedConnectionProof: read.connectionProof,
				expectedViewerId: read.viewerId,
				expectedProjectOwnerId: read.project.owner.id,
				expectedFieldId: read.field.id,
				expectedCurrent: read.current,
				option: progress,
			};
			const before = ctx.requests.length;
			for (const installationOrigin of [undefined, 'https://ghes.example.org']) {
				assert.deepEqual(await ctx.writeStatus({ ...write, installationOrigin: installationOrigin }), {
					ok: false,
					reason: 'invalid-input',
					mutationDispatched: false,
				});
			}
			assert.equal(ctx.requests.length, before);
			const changed = await ctx.writeStatus({ ...write, installationOrigin: read.installationOrigin });
			assert.ok(changed.ok && changed.changed);
			assert.deepEqual(structuredClone(changed.current), progress);
			assert.equal(ctx.mutations().length, 1);
			for (const request of ctx.requests) {
				assert.equal(request.url, `${origin}/api/graphql`);
				assert.equal(request.init?.redirect, 'error');
				const headers = new Headers(request.init?.headers);
				assert.ok(headers.get('authorization')?.endsWith(' selected-token'));
				assert.equal(headers.has('x-github-next-global-id'), false);
			}
		} finally {
			ctx.dispose();
		}
	});
});

projectSuite('memberships', contentType => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectWriteOptions;
	setup(async () => {
		ctx = await fixture(contentType);
		const read = await ctx.list({ ...ctx.target, projectOwner: 'org' });
		assert.ok(read.ok);
		assert.deepEqual(structuredClone(read.projects), [ctx.project]);
		assert.equal(read.memberships[0].id, 'S');
		assert.equal('pullRequest' in read, contentType === 'PullRequest');
		write = {
			...ctx.target,
			expectedRepositoryNodeId: read.repositoryNodeId,
			expectedConnectionProof: read.connectionProof,
			expectedViewerId: read.viewerId,
			expectedProjectOwnerId: 'O1',
			projectId: 'P1',
			projectOwner: 'org',
			expectedItem: null,
			action: 'add',
		};
	});
	teardown(() => ctx.dispose());
	test('adds, archives, restores and removes only the chosen item, including idempotent repeats', async () => {
		for (const action of ['add', 'archive', 'restore', 'remove'] as const) {
			const request = {
				...write,
				action: action,
				expectedItem: action === 'add' ? null : { id: 'T1', isArchived: action === 'restore' },
			};
			const plan = await ctx.resolve(request);
			assert.ok(plan.ok && !plan.changed);
			const result = await ctx.write(request);
			assert.ok(result.ok && result.changed);
			assert.equal(result.memberships[0].id, 'S');
			assert.equal(result.item?.isArchived, action === 'remove' ? undefined : action === 'archive');
			const repeat = await ctx.write(request);
			assert.ok(repeat.ok && !repeat.changed);
		}
		assert.equal(ctx.mutations().length, 4);
	});
	test('distinguishes insufficient OAuth scope from project permission', async () => {
		ctx.state.membershipReadError = 'INSUFFICIENT_SCOPES';
		const check = async (reason: string) =>
			assert.deepEqual(await ctx.write(write), {
				ok: false,
				reason: reason,
				mutationDispatched: false,
			});
		await check('project-scope');
		ctx.state.membershipReadError = '';
		ctx.state.scope = 'read:project';
		await check('project-scope');
		ctx.state.scope = 'project';
		ctx.project.viewerCanUpdate = false;
		await check('forbidden');
		assert.equal(ctx.mutations().length, 0);
	});
	(['add', 'remove', 'archive', 'restore'] as const).forEach(action => {
		(['project-scope', 'unknown'] as const).forEach(reason => {
			test(`reports ${reason} after one ${action} dispatch with a scope error`, async () => {
				const item = { id: 'T1', isArchived: action === 'restore' };
				if (action !== 'add') {
					ctx.items.push({ ...item, project: ctx.project });
				}

				const receiptField = action === 'remove' ? 'deletedItemId' : 'item';
				ctx.state.membershipScopeErrorPath = reason === 'project-scope' ? ['result'] : ['result', receiptField];
				assert.deepEqual(
					await ctx.write({ ...write, action: action, expectedItem: action === 'add' ? null : item }),
					{
						ok: false,
						reason: reason,
					},
				);
				assert.equal(ctx.mutations().length, 1);
			});
		});
	});
	test('finds later projects and rejects a different viewer between pages', async () => {
		ctx.state.paginate = true;
		const result = await ctx.list({ ...ctx.target, projectOwner: 'org' });
		assert.ok(result.ok);
		assert.deepEqual(
			result.projects.map(p => p.id),
			['P2', 'P1'],
		);
		ctx.state.secondViewer = 'another';
		const refused = await ctx.write(write);
		assert.ok(!refused.ok && refused.reason === 'no-connection');
		assert.equal(ctx.mutations().length, 0);
	});
	test('rejects membership pages for a different content type before planning or dispatch', async () => {
		ctx.state.listType = ctx.otherType;
		const expected = { ok: false, reason: 'project-changed', mutationDispatched: false };
		assert.deepEqual(await ctx.resolve(write), expected);
		assert.deepEqual(await ctx.write(write), expected);
		assert.equal(ctx.mutations().length, 0);
	});
	test('never treats a hidden project as an already removed membership', async () => {
		ctx.state.hidden = true;
		const result = await ctx.write({
			...write,
			action: 'remove',
			expectedItem: { id: 'T1', isArchived: false },
		});
		assert.ok(!result.ok && result.reason === 'project-unavailable');
		assert.equal(ctx.mutations().length, 0);
	});
	test('refuses replaced items and changed identities', async () => {
		ctx.items.push({ id: 'replacement', project: ctx.project, isArchived: false });
		const result = await ctx.write({
			...write,
			action: 'remove',
			expectedItem: { id: 'T1', isArchived: false },
		});
		assert.ok(!result.ok && result.reason === 'project-changed');
		ctx.state.viewerId = 'V2';
		assert.equal((await ctx.write(write)).ok, false);
		assert.equal(ctx.mutations().length, 0);
	});
	if (contentType === 'PullRequest') {
		test('requires the membership to agree with the catalog project identity and access', async () => {
			const member = {
				id: 'T1',
				project: { ...ctx.project, owner: { ...ctx.project.owner, id: 'other' } },
				isArchived: false,
			};
			ctx.items.push(member);
			const request = { ...write, action: 'archive', expectedItem: { id: 'T1', isArchived: false } } as const;
			assert.deepEqual(await ctx.write(request), {
				ok: false,
				reason: 'project-changed',
				mutationDispatched: false,
			});
			member.project.owner = ctx.project.owner;
			member.project.viewerCanUpdate = false;
			assert.deepEqual(await ctx.write(request), { ok: false, reason: 'forbidden', mutationDispatched: false });
			assert.equal(ctx.mutations().length, 0);
		});

		test('reports an uncertain outcome if the membership read loses access after dispatch', async () => {
			ctx.state.afterMembershipWrite = () => {
				ctx.state.membershipReadError = 'FORBIDDEN';
			};
			assert.deepEqual(await ctx.write(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
		});
	}
	(['lose', 'ignore'] as const).forEach(key => {
		test(`never retries an unconfirmed mutation ${key}`, async () => {
			ctx.state[key] = true;
			assert.deepEqual(await ctx.write(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

projectSuite('Status', contentType => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectStatusWriteOptions;
	setup(async () => {
		ctx = await fixture(contentType);
		ctx.items.push({ id: 'T1', project: ctx.project, isArchived: false });
		const read = await ctx.resolveStatus({ ...ctx.itemTarget, forWrite: true });
		assert.ok(read.ok);
		assert.deepEqual(structuredClone(read.current), todo);
		assert.deepEqual(structuredClone(read.field.options), ctx.status.field.options);
		write = {
			...ctx.itemTarget,
			expectedRepositoryNodeId: read.repositoryNodeId,
			expectedConnectionProof: read.connectionProof,
			expectedViewerId: read.viewerId,
			expectedProjectOwnerId: read.project.owner.id,
			expectedFieldId: read.field.id,
			expectedCurrent: read.current,
			option: progress,
		};
	});
	teardown(() => ctx.dispose());

	async function refused(reason: string, changes: Partial<GitHubIssueProjectStatusWriteOptions> = {}) {
		assert.deepEqual(await ctx.writeStatus({ ...write, ...changes }), {
			ok: false,
			reason: reason,
			mutationDispatched: false,
		});
		assert.equal(ctx.mutations().length, 0);
	}

	test('sets Todo to In Progress and clears only the approved field with the selected account', async () => {
		const set = await ctx.writeStatus(write);
		assert.ok(set.ok && set.changed);
		assert.deepEqual(structuredClone(set.current), progress);
		assert.equal(('issue' in set ? set.issue : set.pullRequest).state, 'open');
		assert.deepEqual(structuredClone(set.memberships), ctx.items);
		const clear = await ctx.writeStatus({
			...write,
			expectedCurrent: progress,
			option: null,
		});
		assert.ok(clear.ok && clear.changed);
		assert.equal(clear.current, null);
		const repeat = await ctx.writeStatus({
			...write,
			expectedCurrent: null,
			option: null,
		});
		assert.ok(repeat.ok && !repeat.changed);
		assert.equal(ctx.mutations().length, 2);
		const target = { projectId: 'P1', itemId: 'T1', fieldId: 'F1' };
		for (const [i, request] of ctx.mutations().entries()) {
			assert.ok(typeof request.init?.body === 'string');
			const { query, variables } = JSON.parse(request.init.body) as { query: string; variables: unknown };
			assert.match(query, i === 0 ? /updateProjectV2ItemFieldValue\(/ : /clearProjectV2ItemFieldValue\(/);
			assert.deepEqual(variables, {
				input: i === 0 ? { ...target, value: { singleSelectOptionId: progress.id } } : target,
			});
		}
		for (const request of ctx.requests) {
			assert.match(new Headers(request.init?.headers).get('authorization') ?? '', /selected-token$/);
		}
	});
	test('returns provider automation effects on the content and sibling without extra writes', async () => {
		ctx.status.afterWrite = () => {
			ctx.state.content.state = 'CLOSED';
			ctx.items[0].isArchived = true;
		};
		const result = await ctx.writeStatus(write);
		assert.ok(result.ok && result.changed);
		assert.equal(('issue' in result ? result.issue : result.pullRequest).state, 'closed');
		assert.equal(result.memberships[0].isArchived, true);
		assert.equal(ctx.mutations().length, 1);
	});
	test('allows read-only access but blocks approval and dispatch without project scope or permission', async () => {
		ctx.state.scope = 'read:project';
		const read = await ctx.resolveStatus(ctx.itemTarget);
		assert.ok(read.ok && read.hasProjectScope === false);
		assert.deepEqual(await ctx.resolveStatus({ ...ctx.itemTarget, forWrite: true }), {
			ok: false,
			reason: 'project-scope',
			mutationDispatched: false,
		});
		await refused('project-scope', { forWrite: false });
		ctx.state.scope = 'project';
		ctx.items[1].isArchived = true;
		await refused('forbidden');
		ctx.items[1].isArchived = false;
		ctx.status.project = { ...ctx.project, viewerCanUpdate: false };
		await refused('forbidden');
		ctx.project.closed = true;
		await refused('forbidden');
	});
	test('distinguishes unsupported, unavailable, scope and provider errors', async () => {
		ctx.status.error = 'INSUFFICIENT_SCOPES';
		await refused('project-scope');
		ctx.status.error = 'FORBIDDEN';
		await refused('forbidden');
		ctx.status.error = 'RATE_LIMITED';
		await refused('rate-limit');
		ctx.status.error = '';
		ctx.status.field.isIssueField = true;
		await refused('unsupported');
		ctx.items.pop();
		await refused('project-unavailable');
	});
	test('distinguishes scope rejection at dispatch from preflight refusal', async () => {
		ctx.status.scopeErrorPath = ['result'];
		assert.deepEqual(await ctx.writeStatus(write), {
			ok: false,
			reason: 'project-scope',
		});
		assert.equal(ctx.mutations().length, 1);
	});
	test('keeps a nested mutation response error uncertain', async () => {
		ctx.status.scopeErrorPath = ['result', 'projectV2Item', 'project'];
		assert.deepEqual(await ctx.writeStatus(write), { ok: false, reason: 'unknown' });
		assert.equal(ctx.mutations().length, 1);
	});
	test('requires explicit null to clear a value', async () => {
		await refused('invalid-input', { option: undefined });
		await refused('invalid-input', { expectedCurrent: undefined });
	});
	test('rejects sibling options and stale choices even when the approved destination now matches', async () => {
		await refused('project-changed', { option: { ...progress, id: 'sibling-id' } });
		await refused('project-changed', { option: { ...progress, name: 'Renamed' } });
		await refused('project-changed', { expectedCurrent: null });
		await refused('project-changed', { expectedFieldId: 'different' });
		await refused('project-changed', { itemId: 'S' });
		ctx.status.current = progress.id;
		await refused('project-changed');
	});
	test('rejects changes to account, project owner or item content', async () => {
		await refused('no-connection', { expectedConnectionProof: 'expired' });
		await refused('project-changed', { expectedViewerId: 'other' });
		await refused('project-changed', { expectedProjectOwnerId: 'other' });
		await refused('not-found', { expectedNodeId: 'other' });
		await refused('not-found', { expectedRepositoryNodeId: 'other' });
		ctx.status.repositoryId = 'another-repo';
		await refused('project-changed');
		ctx.status.repositoryId = ctx.state.repository.id;
		ctx.status.contentId = 'another-content';
		await refused('project-changed');
		ctx.status.contentId = ctx.target.expectedNodeId;
		ctx.status.project = { ...ctx.project, id: 'P2' };
		ctx.status.field.project.id = 'P2';
		await refused('project-changed');
		ctx.status.project = ctx.project;
		ctx.status.field.project.id = ctx.project.id;
		ctx.status.contentType = ctx.otherType;
		await refused('project-changed');
		ctx.status.viewerId = 'another';
		await refused('no-connection');
	});
	(['lose', 'ignore', 'read failure'] as const).forEach(key => {
		test(`does not retry after an uncertain result (${key})`, async () => {
			if (key === 'read failure') {
				ctx.status.afterWrite = () => {
					ctx.status.error = 'FORBIDDEN';
				};
			} else {
				ctx.state[key] = true;
			}
			assert.deepEqual(await ctx.writeStatus(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

projectSuite('fields', contentType => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectFieldWriteOptions;
	let fields: GitHubIssueProjectFieldWriteOptions['expectedField'][];
	setup(async () => {
		ctx = await fixture(contentType);
		ctx.items.push({ id: 'T1', project: ctx.project, isArchived: false });
		const read = await ctx.resolveFields({ ...ctx.itemTarget, forWrite: true });
		assert.ok(read.ok);
		fields = read.fields;
		write = {
			...ctx.itemTarget,
			expectedRepositoryNodeId: read.repositoryNodeId,
			expectedConnectionProof: read.connectionProof,
			expectedViewerId: read.viewerId,
			expectedProjectOwnerId: read.project.owner.id,
			expectedField: fields[0],
			value: { type: 'number', number: 0 },
		};
	});
	teardown(() => ctx.dispose());

	async function refused(reason: string, changes: Partial<GitHubIssueProjectFieldWriteOptions> = {}) {
		assert.deepEqual(await ctx.writeField({ ...write, ...changes }), {
			ok: false,
			reason: reason,
			mutationDispatched: false,
		});
		assert.equal(ctx.mutations().length, 0);
	}

	const cases = [
		['points', 'Number', { type: 'number', number: 0 }, { number: 0 }, { number: 0 }],
		['notes', 'Text', { type: 'text', text: ' 🧪 ' }, { text: ' 🧪 ' }, { text: ' 🧪 ' }],
		['due', 'Date', { type: 'date', date: '2028-02-29' }, { date: '2028-02-29' }, { date: '2028-02-29' }],
		[
			'sprint',
			'Iteration',
			{ type: 'iteration', iterationId: todo.id },
			{ iterationId: todo.id },
			{ iterationId: todo.id },
		],
		[
			'priority',
			'SingleSelect',
			{ type: 'singleSelect', optionId: todo.id },
			{ singleSelectOptionId: todo.id },
			{ optionId: todo.id },
		],
		[
			'tags',
			'MultiSelect',
			{ type: 'multiSelect', optionIds: [todo.id, progress.id] },
			{ multiSelectOptionIds: [todo.id, progress.id] },
			{ options: [{ id: progress.id }, { id: todo.id }] },
		],
	] satisfies [string, string, GitHubIssueProjectFieldWriteOptions['value'], object, object][];
	cases.forEach(([id, kind, value, input, result]) => {
		test(`sets, skips a matching value and clears only the approved ${kind} field`, async () => {
			const field = fields.find(f => f.id === id);
			assert.ok(field?.editable && field.current === null);
			const request = { ...write, expectedField: field, value: value };
			ctx.status.afterWrite = () => {
				ctx.fields.values = [
					{ __typename: `ProjectV2ItemField${kind}Value`, field: { id: id }, item: { id: 'T1' }, ...result },
				];
			};
			const set = await ctx.writeField(request);
			assert.ok(set.ok && set.changed);
			assert.deepEqual(structuredClone(set.memberships), ctx.items);
			const updated = set.fields.find(f => f.id === id);
			assert.ok(updated && updated.current !== null);
			const repeat = await ctx.writeField({ ...request, expectedField: updated });
			assert.ok(repeat.ok && !repeat.changed);
			ctx.status.afterWrite = () => {
				ctx.fields.values = [];
			};
			const clear = await ctx.writeField({
				...request,
				expectedField: updated,
				value: null,
			});
			assert.ok(clear.ok && clear.changed);
			assert.equal(clear.fields.find(f => f.id === id)?.current, null);
			assert.equal(ctx.mutations().length, 2);
			for (const [i, mutation] of ctx.mutations().entries()) {
				assert.ok(typeof mutation.init?.body === 'string');
				const body = JSON.parse(mutation.init.body) as { query: string; variables: unknown };
				assert.match(
					body.query,
					i === 0 ? /updateProjectV2ItemFieldValue\(/ : /clearProjectV2ItemFieldValue\(/,
				);
				const target = { itemId: 'T1', projectId: 'P1', fieldId: id };
				assert.deepEqual(body.variables, { input: i === 0 ? { ...target, value: input } : target });
			}
			for (const req of ctx.requests) {
				assert.match(new Headers(req.init?.headers).get('authorization') ?? '', /selected-token$/);
			}
		});
	});

	test('blocks generic Status, mirrored issue and read-only writes even with forged editability', async () => {
		assert.deepEqual(
			fields.filter(f => !f.editable).map(f => f.id),
			['F1', 'mirror', 'title'],
		);
		for (const field of fields.filter(f => !f.editable)) {
			await refused('unsupported', { expectedField: { ...field, editable: true }, value: null });
		}
	});

	test('requires an explicit clear and rejects malformed values', async () => {
		await refused('invalid-input', { value: undefined });
		await refused('invalid-input', { expectedField: undefined });
		await refused('invalid-input', { value: { type: 'number', number: Infinity } });
		await refused('invalid-input', { value: { type: 'text', text: 'wrong type' } });
		await refused('invalid-input', { expectedField: fields[1], value: { type: 'text', text: '  ' } });
		await refused('invalid-input', { expectedField: fields[2], value: { type: 'date', date: '2027-02-29' } });
		for (const ids of [[], [todo.id, todo.id]]) {
			await refused('invalid-input', {
				expectedField: fields[4],
				value: { type: 'multiSelect', optionIds: ids },
			});
		}
	});

	test('rejects foreign options, renamed choices and changes to the field or approved value', async () => {
		await refused('project-changed', {
			expectedField: fields[3],
			value: { type: 'singleSelect', optionId: 'other' },
		});
		await refused('project-changed', {
			expectedField: fields[4],
			value: { type: 'multiSelect', optionIds: [todo.id, 'other'] },
		});
		await refused('project-changed', {
			expectedField: fields[5],
			value: { type: 'iteration', iterationId: 'other' },
		});
		await refused('project-changed', {
			expectedField: { ...fields[4], options: [todo, { ...progress, name: 'Old' }] },
			value: null,
		});
		await refused('project-changed', { expectedField: { ...fields[0], name: 'Old' } });
		await refused('project-changed', { expectedField: { ...fields[0], id: 'removed' } });
		ctx.fields.values = [
			{
				__typename: 'ProjectV2ItemFieldNumberValue',
				field: { id: 'points' },
				item: { id: 'T1' },
				number: 0,
			},
		];
		await refused('project-changed');
	});

	test('can clear existing blank text without treating it as an empty field', async () => {
		ctx.fields.values = [
			{ __typename: 'ProjectV2ItemFieldTextValue', field: { id: 'notes' }, item: { id: 'T1' }, text: ' ' },
		];
		const read = await ctx.resolveFields({ ...ctx.itemTarget, forWrite: true });
		assert.ok(read.ok);
		ctx.status.afterWrite = () => {
			ctx.fields.values = [];
		};
		const result = await ctx.writeField({
			...write,
			expectedField: read.fields[1],
			value: null,
		});
		assert.ok(result.ok && result.changed);
		assert.equal(ctx.mutations().length, 1);
	});

	test('preserves an unrelated field and sibling membership when editing a field', async () => {
		const note = {
			__typename: 'ProjectV2ItemFieldTextValue',
			field: { id: 'notes' },
			item: { id: 'T1' },
			text: 'Keep this',
		};
		ctx.fields.values = [note];
		ctx.status.afterWrite = () => {
			ctx.fields.values.push({
				__typename: 'ProjectV2ItemFieldNumberValue',
				field: { id: 'points' },
				item: { id: 'T1' },
				number: 0,
			});
		};
		const result = await ctx.writeField(write);
		assert.ok(result.ok && result.changed);
		assert.deepEqual(result.fields.find(f => f.id === 'notes')?.current, { type: 'text', text: note.text });
		assert.deepEqual(structuredClone(result.memberships), ctx.items);
		assert.equal(ctx.mutations().length, 1);
	});

	test('rechecks the connection, viewer, repository, content, project, item and content type', async () => {
		await refused('no-connection', { expectedConnectionProof: 'expired' });
		await refused('project-changed', { expectedViewerId: 'another' });
		await refused('project-changed', { expectedProjectOwnerId: 'another' });
		await refused('not-found', { expectedRepositoryNodeId: 'another' });
		await refused('not-found', { expectedNodeId: 'another' });
		await refused('project-unavailable', { projectId: 'missing' });
		await refused('project-changed', { itemId: 'S' });
		ctx.fields.contentType = ctx.otherType;
		await refused('project-changed');
		ctx.status.viewerId = 'another';
		await refused('no-connection');
	});

	test('reads with read-only scope and blocks revoked access before dispatch', async () => {
		ctx.state.scope = 'read:project';
		const read = await ctx.resolveFields(ctx.itemTarget);
		assert.ok(read.ok && read.hasProjectScope === false);
		await refused('project-scope', { forWrite: false });
		ctx.state.scope = 'project';
		ctx.items[1].isArchived = true;
		await refused('forbidden');
		ctx.items[1].isArchived = false;
		ctx.status.project = { ...ctx.project, viewerCanUpdate: false };
		await refused('forbidden');
		ctx.status.error = 'INSUFFICIENT_SCOPES';
		await refused('project-scope');
		ctx.status.error = 'RATE_LIMITED';
		await refused('rate-limit');
	});

	test('does not dispatch if the host retires the session during field discovery', async () => {
		let current = true;
		ctx.fields.onRead = () => {
			current = false;
		};
		assert.deepEqual(await ctx.writeField(write, () => current), {
			ok: false,
			reason: 'no-connection',
			mutationDispatched: false,
		});
		assert.equal(ctx.mutations().length, 0);
	});

	['lost response', 'unconfirmed value', 'read error', 'retired session'].forEach(scenario => {
		test(`never replays a mutation after dispatch with ${scenario}`, async () => {
			let current = true;
			ctx.state.lose = scenario === 'lost response';
			ctx.status.afterWrite = () => {
				if (scenario === 'read error') {
					ctx.status.error = 'FORBIDDEN';
				}
				current = scenario !== 'retired session';
			};
			assert.deepEqual(await ctx.writeField(write, () => current), {
				ok: false,
				reason: 'unknown',
			});
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

suite('GitHub pull request project target', () => {
	test('requires the canonical pull request in the base repository and rejects moved or archived targets', async () => {
		const ctx = await fixture('PullRequest');
		try {
			const read = (expectedNodeId = ctx.target.expectedNodeId) =>
				ctx.list({ ...ctx.target, expectedNodeId: expectedNodeId });
			const refused = async (reason: string, expectedNodeId?: string) =>
				assert.deepEqual(await read(expectedNodeId), { ok: false, reason: reason, mutationDispatched: false });
			ctx.state.content.state = 'MERGED';
			const merged = await read();
			assert.ok(merged.ok && 'pullRequest' in merged);
			assert.equal(merged.pullRequest.state, 'merged');
			await refused('invalid-input', '');
			await refused('not-found', 'PR_other');
			ctx.state.content.repository.id = 'fork';
			await refused('not-found');
			ctx.state.content.repository.id = ctx.state.repository.id;
			ctx.state.content.url = 'https://github.example/Org/Repo/pull/42';
			await refused('not-found');
			ctx.state.content.url = 'https://github.com/Org/Repo/issues/42';
			await refused('not-found');
			ctx.state.content.url = merged.pullRequest.url;
			ctx.state.content.__typename = 'Issue';
			await refused('not-found');
			ctx.state.content.__typename = 'PullRequest';
			ctx.state.repository.isArchived = true;
			await refused('forbidden');
			assert.equal(ctx.mutations().length, 0);
		} finally {
			ctx.dispose();
		}
	});
});
