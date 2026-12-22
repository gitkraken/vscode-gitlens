import * as assert from 'node:assert/strict';
import { setup, suite, teardown, test } from 'mocha';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import { GitCloudHostIntegrationId } from '../constants.js';
import type { GitHubIssueFieldWriteOptions } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { assertRestWriteIntents, recordHttpRequests } from './recordingHttp.js';

const scope = {
	providerId: GitCloudHostIntegrationId.GitHub,
	connectionId: 'selected',
	expectedLogin: 'viewer',
	owner: 'org',
	repo: 'repo',
};
const issue = { ...scope, expectedNodeId: 'I_42', number: 42 };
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
		permission: 'WRITE',
		visibility: 'all' as string | undefined,
		owner: 'O_org',
		login: 'viewer',
		option: 'Low',
		current: 8 as number | null,
		deny: false,
		drop: false,
		missing: false,
		stale: false,
	};
	runtime.http.fetch = async (url, init) => {
		const path = String(url);
		if (path.endsWith('/graphql')) {
			assert.ok(typeof init?.body === 'string');
			if (init.body.includes('query WriteViewer')) {
				return Response.json({ data: { viewer: { login: state.login } } });
			}

			const target = {
				__typename: 'Issue',
				id: issue.expectedNodeId,
				number: 42,
				url: 'https://github.com/Org/Repo/issues/42',
				title: 'Title',
				body: 'Body',
				state: 'OPEN',
				repository: { id: repository.id, name: 'Repo', owner: { login: 'Org' } },
				fieldRepository: {
					viewerPermission: state.permission,
					owner: { __typename: 'Organization', id: state.owner },
				},
			};
			return Response.json({ data: { repository: { ...repository, issue: target }, node: target } });
		}

		const options = [
			{ id: 8, name: 'High' },
			{ id: 9, name: state.option },
		];
		if (path.includes('/orgs/org/issue-fields')) {
			if (state.deny) return Response.json({}, { status: 403 });
			return Response.json(
				['single_select', 'date', 'multi_select', 'number', 'text'].map((data_type, index) => ({
					id: index + 1,
					node_id: `IF_${index}`,
					name: `Field ${index}`,
					data_type: data_type,
					visibility: state.visibility,
					options: options,
				})),
			);
		}
		if (init?.method === 'POST' || init?.method === 'DELETE') {
			if (!state.stale) {
				state.current = init.method === 'DELETE' ? null : 9;
			}
			if (state.drop) throw new Error('lost response');
			return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json([]);
		}
		return Response.json(
			state.current === null
				? []
				: [
						{
							issue_field_id: 1,
							issue_field_name: 'Field 0',
							data_type: 'single_select',
							value: state.current,
							single_select_option: state.missing ? undefined : options.find(o => o.id === state.current),
						},
					],
		);
	};
	const requests = recordHttpRequests(runtime.http);
	const manager = createIntegrationManager(runtime);
	return {
		manager: manager,
		state: state,
		requests: requests,
		dispose: () => {
			manager.dispose();
			configured.dispose();
		},
	};
}

suite('GitHub issue fields', () => {
	let ctx: Awaited<ReturnType<typeof fixture>>;
	let write: GitHubIssueFieldWriteOptions;
	setup(async () => {
		ctx = await fixture();
		const change = { action: 'set', dataType: 'single_select', optionId: 9 } as const;
		const result = await ctx.manager.resolveGitHubIssueField({ ...issue, fieldId: 1, change: change });
		assert.ok(result.ok, JSON.stringify(result));
		write = {
			...issue,
			fieldId: 1,
			change: change,
			expectedConnectionProof: result.connectionProof,
			expectedRepositoryNodeId: result.repositoryNodeId,
			expectedOrganizationNodeId: result.organizationNodeId,
			expectedField: result.field,
			expectedCurrent: result.current,
		};
	});
	teardown(() => ctx.dispose());
	test('reads all visible definitions and gates unverified editors', async () => {
		const result = await ctx.manager.listGitHubIssueFields(issue);
		assert.ok(result.ok);
		assert.deepEqual(
			result.fields.map(f => f.editable),
			[true, true, false, false, false],
		);
		assert.equal(result.fields[1].current, null);
		assert.deepEqual(result.fields[0].current, { dataType: 'single_select', option: { id: 8, name: 'High' } });
		for (const fieldId of [3, 4, 5]) {
			const blocked = await ctx.manager.resolveGitHubIssueField({
				...issue,
				fieldId: fieldId,
				change: { action: 'clear' },
			});
			assert.equal(blocked.ok, false);
		}
	});
	test('validates dates and rejects missing or mismatched option identities', async () => {
		const resolveDate = (value: string) =>
			ctx.manager.resolveGitHubIssueField({
				...issue,
				fieldId: 2,
				change: { action: 'set', dataType: 'date', value: value },
			});
		const valid = await resolveDate('2028-02-29');
		assert.ok(valid.ok);
		assert.deepEqual(valid.selected, { dataType: 'date', value: '2028-02-29' });
		assert.equal((await resolveDate('2026-02-29')).ok, false);
		assert.equal(
			(
				await ctx.manager.resolveGitHubIssueField({
					...issue,
					fieldId: 1,
					change: { action: 'set', dataType: 'single_select', optionId: 444 },
				})
			).ok,
			false,
		);
		assertRestWriteIntents(ctx.requests, []);
	});
	test('keeps denied and incomplete reads distinct from an absent value', async () => {
		ctx.state.deny = true;
		assert.deepEqual(await ctx.manager.listGitHubIssueFields(issue), {
			ok: false,
			reason: 'forbidden',
			mutationDispatched: false,
		});
		ctx.state.deny = false;
		ctx.state.missing = true;
		assert.equal((await ctx.manager.listGitHubIssueFields(issue)).ok, false);
		ctx.state.missing = false;
		ctx.state.current = null;
		const empty = await ctx.manager.listGitHubIssueFields(issue);
		assert.ok(empty.ok);
		assert.equal(empty.fields[0].current, null);
	});
	test('targets a single option by ID and clears it once', async () => {
		const result = await ctx.manager.writeGitHubIssueField(write);
		assert.ok(result.ok, JSON.stringify(result));
		assert.deepEqual(result.current, result.selected);
		const post = ctx.requests.find(r => r.intent === 'mutation');
		assert.equal(post?.url, 'https://api.github.com/repos/org/repo/issues/42/issue-field-values');
		assert.ok(typeof post?.init?.body === 'string');
		assert.deepEqual(JSON.parse(post.init.body), { issue_field_values: [{ field_id: 1, value: 'Low' }] });
		const clear = { ...write, expectedCurrent: result.current, change: { action: 'clear' } as const };
		const cleared = await ctx.manager.writeGitHubIssueField(clear);
		assert.ok(cleared.ok);
		assert.equal(cleared.current, null);
		assert.ok((await ctx.manager.writeGitHubIssueField(clear)).ok);
		assertRestWriteIntents(ctx.requests, ['POST', 'DELETE']);
		assert.ok(ctx.requests.some(r => r.init?.method === 'DELETE' && r.url === `${post.url}/1`));
	});
	[
		{ permission: 'READ' },
		{ visibility: undefined },
		{ visibility: 'unrecognized' },
		{ login: 'other' },
		{ owner: 'other' },
		{ option: 'renamed' },
		{ current: null },
		{ deny: true },
		{ missing: true },
	].forEach(patch => {
		test(`rejects drift or incomplete data ${JSON.stringify(patch)}`, async () => {
			Object.assign(ctx.state, patch);
			const result = await ctx.manager.writeGitHubIssueField(write);
			assert.ok(!result.ok);
			assert.equal(result.mutationDispatched, false);
			assertRestWriteIntents(ctx.requests, []);
		});
	});
	[{ drop: true }, { stale: true }].forEach(patch => {
		test(`does not replay an uncertain write ${JSON.stringify(patch)}`, async () => {
			Object.assign(ctx.state, patch);
			const result = await ctx.manager.writeGitHubIssueField(write);
			assert.ok(!result.ok);
			assert.equal(result.mutationDispatched, undefined);
			assertRestWriteIntents(ctx.requests, ['POST']);
		});
	});
});
