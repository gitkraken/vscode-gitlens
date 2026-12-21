import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId } from '../constants.js';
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
const issue = { ...scope, expectedNodeId: 'I_42', number: 42 };
const todo = { id: 'todo-id', name: 'Todo' };
const progress = { id: 'next-id', name: 'In Progress' };
const itemTarget = { ...issue, projectOwner: 'org', projectId: 'P1', itemId: 'T1' };
async function fixture() {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const store = async (id: string, token: string) =>
		configured.storeSession(scope.providerId, {
			id: id,
			accessToken: token,
			account: { id: id, label: id },
			scopes: ['repo'],
			cloud: true,
			type: 'oauth',
			domain: 'github.com',
		});
	await store('primary', 'primary-token');
	await store(scope.connectionId, 'selected-token');
	const repository = { id: 'R_12', isArchived: false, hasIssuesEnabled: true };
	const state = {
		login: 'Viewer',
		repository: repository,
		issue: {
			__typename: 'Issue',

			id: issue.expectedNodeId,
			number: issue.number,
			url: 'https://github.com/Org/Repo/issues/42',
			title: 'Title',
			body: 'Body',
			state: 'OPEN',
			repository: { id: 'R_12', name: 'Repo', owner: { login: 'Org' } },
		},
		scope: 'repo, project',
		deny: false,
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
		url: 'https://github.com/orgs/org/projects/1',
		closed: false,
		viewerCanUpdate: true,
	};
	const sibling = { id: 'S', isArchived: false, project: { ...project, id: 'P2' } };
	const items = [sibling];
	const status = {
		contentId: issue.expectedNodeId,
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
		contentType: 'Issue',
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
		if (query.includes('query IssueWriteTarget') || query.includes('query IssueByNumber')) {
			return respond({ repository: { ...repository, issue: state.issue }, node: state.issue });
		}
		if (query.includes('query IssueProjects')) {
			if (state.deny) return Response.json({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'project' }] });
			return respond({ viewer: viewer, node: { id: state.issue.id, projectItems: page(items) } });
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
					content: { id: status.contentId, repository: { id: status.repositoryId } },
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

		if (query.includes('mutation AddProjectV2ItemById')) {
			assert.equal(variables.input.contentId, issue.expectedNodeId);
			if (!state.ignore) {
				items.push({ id: 'T1', project: project, isArchived: false });
			}
		} else {
			assert.equal(variables.input.itemId, 'T1');
			if (query.includes('mutation DeleteProjectV2Item')) {
				items.pop();
				return respond({ result: { deletedItemId: 'T1' } });
			}

			items[1].isArchived = query.includes('mutation ArchiveProjectV2Item');
		}
		if (state.lose) throw new Error('lost response');

		return respond({ result: { item: { id: 'T1' } } });
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager(runtime);
	return {
		manager: manager,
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

suite('GitHub issue project memberships', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectWriteOptions;
	setup(async () => {
		ctx = await fixture();
		const read = await ctx.manager.listGitHubIssueProjects({ ...scope, number: 42, projectOwner: 'org' });
		assert.ok(read.ok);
		assert.deepEqual(structuredClone(read.projects), [ctx.project]);
		assert.equal(read.memberships[0].id, 'S');
		write = {
			...issue,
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
			const result = await ctx.manager.writeGitHubIssueProject(request);
			assert.ok(result.ok && result.changed);
			assert.equal(result.memberships[0].id, 'S');
			assert.equal(result.item?.isArchived, action === 'remove' ? undefined : action === 'archive');
			const repeat = await ctx.manager.writeGitHubIssueProject(request);
			assert.ok(repeat.ok && !repeat.changed);
		}
		assert.equal(ctx.mutations().length, 4);
	});
	test('distinguishes insufficient OAuth scope from project permission', async () => {
		ctx.state.deny = true;
		const check = async (reason: string) =>
			assert.deepEqual(await ctx.manager.writeGitHubIssueProject(write), {
				ok: false,
				reason: reason,
				mutationDispatched: false,
			});
		await check('project-scope');
		ctx.state.deny = false;
		ctx.state.scope = 'read:project';
		await check('project-scope');
		ctx.state.scope = 'project';
		ctx.project.viewerCanUpdate = false;
		await check('forbidden');
		assert.equal(ctx.mutations().length, 0);
	});
	test('finds later projects and rejects a different viewer between pages', async () => {
		ctx.state.paginate = true;
		const result = await ctx.manager.listGitHubIssueProjects({ ...issue, projectOwner: 'org' });
		assert.ok(result.ok);
		assert.deepEqual(
			result.projects.map(p => p.id),
			['P2', 'P1'],
		);
		ctx.state.secondViewer = 'another';
		const refused = await ctx.manager.writeGitHubIssueProject(write);
		assert.ok(!refused.ok && refused.reason === 'no-connection');
		assert.equal(ctx.mutations().length, 0);
	});
	test('never treats a hidden project as an already removed membership', async () => {
		ctx.state.hidden = true;
		const result = await ctx.manager.writeGitHubIssueProject({
			...write,
			action: 'remove',
			expectedItem: { id: 'T1', isArchived: false },
		});
		assert.ok(!result.ok && result.reason === 'project-unavailable');
		assert.equal(ctx.mutations().length, 0);
	});
	test('refuses replaced items and changed identities', async () => {
		ctx.items.push({ id: 'replacement', project: ctx.project, isArchived: false });
		const result = await ctx.manager.writeGitHubIssueProject({
			...write,
			action: 'remove',
			expectedItem: { id: 'T1', isArchived: false },
		});
		assert.ok(!result.ok && result.reason === 'project-changed');
		ctx.state.viewerId = 'V2';
		assert.equal((await ctx.manager.writeGitHubIssueProject(write)).ok, false);
		assert.equal(ctx.mutations().length, 0);
	});
	(['lose', 'ignore'] as const).forEach(key => {
		test(`never retries an unconfirmed mutation ${key}`, async () => {
			ctx.state[key] = true;
			assert.deepEqual(await ctx.manager.writeGitHubIssueProject(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

suite('GitHub issue project Status', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectStatusWriteOptions;
	setup(async () => {
		ctx = await fixture();
		ctx.items.push({ id: 'T1', project: ctx.project, isArchived: false });
		const read = await ctx.manager.resolveGitHubIssueProjectStatus({ ...itemTarget, forWrite: true });
		assert.ok(read.ok);
		assert.deepEqual(structuredClone(read.current), todo);
		assert.deepEqual(structuredClone(read.field.options), ctx.status.field.options);
		write = {
			...itemTarget,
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
		assert.deepEqual(await ctx.manager.writeGitHubIssueProjectStatus({ ...write, ...changes }), {
			ok: false,
			reason: reason,
			mutationDispatched: false,
		});
		assert.equal(ctx.mutations().length, 0);
	}

	test('sets Todo to In Progress and clears only the approved field with the selected account', async () => {
		const set = await ctx.manager.writeGitHubIssueProjectStatus(write);
		assert.ok(set.ok && set.changed);
		assert.deepEqual(structuredClone(set.current), progress);
		assert.equal(set.issue.state, 'open');
		assert.deepEqual(structuredClone(set.memberships), ctx.items);
		const clear = await ctx.manager.writeGitHubIssueProjectStatus({
			...write,
			expectedCurrent: progress,
			option: null,
		});
		assert.ok(clear.ok && clear.changed);
		assert.equal(clear.current, null);
		const repeat = await ctx.manager.writeGitHubIssueProjectStatus({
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
	test('returns provider automation effects on the issue and sibling without extra writes', async () => {
		ctx.status.afterWrite = () => {
			ctx.state.issue.state = 'CLOSED';
			ctx.items[0].isArchived = true;
		};
		const result = await ctx.manager.writeGitHubIssueProjectStatus(write);
		assert.ok(result.ok && result.changed);
		assert.equal(result.issue.state, 'closed');
		assert.equal(result.memberships[0].isArchived, true);
		assert.equal(ctx.mutations().length, 1);
	});
	test('allows read-only access but blocks approval and dispatch without project scope or permission', async () => {
		ctx.state.scope = 'read:project';
		const read = await ctx.manager.resolveGitHubIssueProjectStatus(itemTarget);
		assert.ok(read.ok && read.hasProjectScope === false);
		assert.deepEqual(await ctx.manager.resolveGitHubIssueProjectStatus({ ...itemTarget, forWrite: true }), {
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
		assert.deepEqual(await ctx.manager.writeGitHubIssueProjectStatus(write), {
			ok: false,
			reason: 'project-scope',
		});
		assert.equal(ctx.mutations().length, 1);
	});
	test('keeps a nested mutation response error uncertain', async () => {
		ctx.status.scopeErrorPath = ['result', 'projectV2Item', 'project'];
		assert.deepEqual(await ctx.manager.writeGitHubIssueProjectStatus(write), { ok: false, reason: 'unknown' });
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
		ctx.status.contentId = 'another-issue';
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
			assert.deepEqual(await ctx.manager.writeGitHubIssueProjectStatus(write), { ok: false, reason: 'unknown' });
			assert.equal(ctx.mutations().length, 1);
		});
	});
});

suite('GitHub issue project fields', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueProjectFieldWriteOptions;
	let fields: GitHubIssueProjectFieldWriteOptions['expectedField'][];
	setup(async () => {
		ctx = await fixture();
		ctx.items.push({ id: 'T1', project: ctx.project, isArchived: false });
		const read = await ctx.manager.resolveGitHubIssueProjectFields({ ...itemTarget, forWrite: true });
		assert.ok(read.ok);
		fields = read.fields;
		write = {
			...itemTarget,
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
		assert.deepEqual(await ctx.manager.writeGitHubIssueProjectField({ ...write, ...changes }), {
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
			const set = await ctx.manager.writeGitHubIssueProjectField(request);
			assert.ok(set.ok && set.changed);
			assert.deepEqual(structuredClone(set.memberships), ctx.items);
			const updated = set.fields.find(f => f.id === id);
			assert.ok(updated && updated.current !== null);
			const repeat = await ctx.manager.writeGitHubIssueProjectField({ ...request, expectedField: updated });
			assert.ok(repeat.ok && !repeat.changed);
			ctx.status.afterWrite = () => {
				ctx.fields.values = [];
			};
			const clear = await ctx.manager.writeGitHubIssueProjectField({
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
		const read = await ctx.manager.resolveGitHubIssueProjectFields({ ...itemTarget, forWrite: true });
		assert.ok(read.ok);
		ctx.status.afterWrite = () => {
			ctx.fields.values = [];
		};
		const result = await ctx.manager.writeGitHubIssueProjectField({
			...write,
			expectedField: read.fields[1],
			value: null,
		});
		assert.ok(result.ok && result.changed);
		assert.equal(ctx.mutations().length, 1);
	});

	test('rechecks the connection, viewer, repository, issue, project, item and content type', async () => {
		await refused('no-connection', { expectedConnectionProof: 'expired' });
		await refused('project-changed', { expectedViewerId: 'another' });
		await refused('project-changed', { expectedProjectOwnerId: 'another' });
		await refused('not-found', { expectedRepositoryNodeId: 'another' });
		await refused('not-found', { expectedNodeId: 'another' });
		await refused('project-unavailable', { projectId: 'missing' });
		await refused('project-changed', { itemId: 'S' });
		ctx.fields.contentType = 'PullRequest';
		await refused('project-changed');
		ctx.status.viewerId = 'another';
		await refused('no-connection');
	});

	test('reads with read-only scope and blocks revoked access before dispatch', async () => {
		ctx.state.scope = 'read:project';
		const read = await ctx.manager.resolveGitHubIssueProjectFields(itemTarget);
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
		assert.deepEqual(await ctx.manager.writeGitHubIssueProjectField(write, () => current), {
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
			assert.deepEqual(await ctx.manager.writeGitHubIssueProjectField(write, () => current), {
				ok: false,
				reason: 'unknown',
			});
			assert.equal(ctx.mutations().length, 1);
		});
	});
});
