// This fixture proves that the flattened `@gitkraken/core-gitlens` artifact
// works as a real external consumer would use it: imports only published
// package subpaths, constructs a runtime out of vanilla Node primitives (no
// vscode, no Container), instantiates the manager, and exercises a few surfaces.
//
// If the package ever grows a hidden coupling to VS Code or to GitLens, this
// fixture will fail to type-check or fail at runtime.

import * as assert from 'node:assert/strict';
import type { CliGitProvider } from '@gitkraken/core-gitlens/git-cli/cliGitProvider.js';
import type { Account } from '@gitkraken/core-gitlens/git/models/author.js';
import type { PullRequestShape } from '@gitkraken/core-gitlens/git/models/pullRequest.js';
import type { Repository } from '@gitkraken/core-gitlens/git/models/repository.js';
import type { GitService } from '@gitkraken/core-gitlens/git/service.js';
import { getAutolinks, getBranchAutolinks } from '@gitkraken/core-gitlens/git/utils/autolink.utils.js';
import type { OpenAIProvider } from '@gitkraken/core-gitlens/plus/ai/providers/openaiProvider.js';
import type { GitHubGitProviderInternal } from '@gitkraken/core-gitlens/plus/git-github/providers/githubProvider.js';
import {
	createIntegrationManager,
	type AzurePullRequestCreateCapabilityOptions,
	type AzurePullRequestWriteOptions,
	type AzureServerPullRequestWriteScope,
	type BitbucketPullRequestCreateCapabilityOptions,
	type BitbucketPullRequestMergeStatusOptions,
	type BitbucketPullRequestWriteOptions,
	type BitbucketPullRequestWriteReleaseOptions,
	type BitbucketPullRequestWriteReleaseResult,
	type BitbucketPullRequestWriteResult,
	type BitbucketServerPullRequestWriteOptions,
	type BitbucketServerPullRequestWriteResult,
	type BitbucketServerPullRequestWriteScope,
	type ConfigChangeEvent,
	type GetAutolinkReferencesOptions,
	GitCloudHostIntegrationId,
	type GitHubIssueCloneSelection,
	type GitHubIssueProjectWriteResult,
	type GitHubPullRequestProjectWriteResult,
	type GitLabIssueWriteOptions,
	type GitLabIssueWriteScope,
	type GitLabMergeRequestWriteOptions,
	type GitLabMergeRequestWriteScope,
	GitSelfManagedHostIntegrationId,
	type GitHostIntegration,
	hostFromDomain,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
	type IntegrationsRemoteConfig,
	type IntegrationManager,
	type IntegrationManagerCacheProvider,
	type IntegrationManagerContext,
	type IntegrationStorageProvider,
	type IssueWriteOptions,
	type ListOrgsOptions,
	type ListProjectsOptions,
	type PullRequestDiffFile,
	type PullRequestDiffOptions,
	type PullRequestDiffResult,
	type PullRequestReviewFileComment,
	type PullRequestReviewWriteOptions,
	type RefSet,
	type Sources,
} from '@gitkraken/core-gitlens/plus/integrations/index.js';
import { Emitter } from '@gitkraken/core-gitlens/utils/event.js';
import { Logger } from '@gitkraken/core-gitlens/utils/logger.js';
import { PromiseCache } from '@gitkraken/core-gitlens/utils/promiseCache.js';
import type { Uri } from '@gitkraken/core-gitlens/utils/uri.js';

// Keep the README's representative imports part of this package-level compile contract.
type DocumentedCoreExports = [
	typeof Logger,
	GitService,
	Repository,
	CliGitProvider,
	GitHubGitProviderInternal,
	OpenAIProvider,
	IntegrationsRemoteConfig,
	ListOrgsOptions,
	ListProjectsOptions,
	GetAutolinkReferencesOptions,
	PullRequestDiffFile,
	RefSet,
	Sources,
];
const documentedCoreExportsTypeChecks: DocumentedCoreExports | undefined = undefined;
void documentedCoreExportsTypeChecks;

// Kepler consumes this projection from the packaged manager declaration. Keep the
// reviewed commit reachable without a cast through the flattened Core package.
function reviewedCommitOids(pr: PullRequestShape): (string | undefined)[] {
	return pr.latestReviews?.map(review => review.commitOid) ?? [];
}
void reviewedCommitOids;

function projectsScopePreflight(
	result: Awaited<ReturnType<IntegrationManager['resolveGitHubIssueProject' | 'resolveGitHubPullRequestProject']>>,
): false | null {
	return !result.ok && result.reason === 'project-scope' ? result.mutationDispatched : null;
}
void projectsScopePreflight;

const projectsScopeRejection: GitHubIssueProjectWriteResult & GitHubPullRequestProjectWriteResult = {
	ok: false,
	reason: 'project-scope',
};
void projectsScopeRejection;

function cloneWrite(clone: GitHubIssueCloneSelection): IssueWriteOptions {
	const write = {
		providerId: GitCloudHostIntegrationId.GitHub,
		connectionId: 'selected',
		owner: 'org',
		repo: 'target',
		action: 'create',
		clone: clone,
	} as const;
	// @ts-expect-error A clone requires the login from the preview.
	void (write satisfies IssueWriteOptions);
	return { ...write, expectedLogin: 'selected' };
}
void cloneWrite;

const internalContextStaysPrivate:
	// @ts-expect-error The extension-host context is deliberately not exported by the consumer facade.
	import('@gitkraken/core-gitlens/plus/integrations/index.js').IntegrationServiceContext | undefined = undefined;
const internalCacheStaysPrivate:
	// @ts-expect-error The full GitLens cache contract is deliberately not exported by the consumer facade.
	import('@gitkraken/core-gitlens/plus/integrations/index.js').IntegrationCacheProvider | undefined = undefined;
void internalContextStaysPrivate;
void internalCacheStaysPrivate;

const failures: string[] = [];
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
	return Promise.resolve()
		.then(fn)
		.then(() => console.log(`  ✔ ${name}`))
		.catch(err => {
			failures.push(`${name}: ${err.message ?? err}`);
			console.log(`  ✘ ${name} — ${err.message ?? err}`);
		});
}

function buildRuntime(): IntegrationManagerContext {
	const memory = new Map<string, unknown>();
	const workspace = new Map<string, unknown>();
	const secrets = new Map<string, string>();
	const currentAccounts = new PromiseCache<string, Account | undefined>();

	const storage: IntegrationStorageProvider = {
		get: <T>(key: string) => memory.get(key) as T | undefined,
		store: async <T>(key: string, value: T) => void memory.set(key, value),
		delete: async (key: string) => void memory.delete(key),
		deleteWithPrefix: async (prefix: string) => {
			for (const k of memory.keys()) if (k.startsWith(prefix)) memory.delete(k);
		},
		getWorkspace: <T>(key: string) => workspace.get(key) as T | undefined,
		storeWorkspace: async <T>(key: string, value: T) => void workspace.set(key, value),
		deleteWorkspace: async (key: string) => void workspace.delete(key),
		getSecret: async (key: string) => secrets.get(key),
		storeSecret: async (key: string, value: string) => void secrets.set(key, value),
		deleteSecret: async (key: string) => void secrets.delete(key),
	};
	const cache: IntegrationManagerCacheProvider = {
		getCurrentAccount: (integration, loader, options) => {
			const key = `${integration.id}:${integration.domain ?? ''}:${options?.connectionId ?? ''}:${options?.etag ?? ''}`;
			return currentAccounts.getOrCreate(key, async controller => loader(controller).value, {
				expireOnError: options?.expireOnError,
			});
		},
	};

	return {
		storage: storage,
		account: {
			getAccount: async () => undefined,
			onDidChange: new Emitter<void>().event,
			onDidCheckIn: new Emitter<{ force?: boolean }>().event,
			onDidChangeSessions: new Emitter<{ provider: { id: string } }>().event,
			isTrialOrPaid: async () => false,
			fetchGkApi: () => {
				throw new Error('not implemented in fixture');
			},
			connect: async () => false,
			openManagement: async () => false,
		},
		config: {
			isIntegrationsEnabled: () => true,
			getLaunchpadOptions: () => ({}),
			getRemoteConfigs: () => [],
			onDidChange: new Emitter<ConfigChangeEvent>().event,
		},
		http: {
			isWeb: false,
			userAgent: 'IntegrationsConsumerFixture/0.0.0 (IntegrationsFixture/fixture-1.0.0; node-fixture)',
			fetch: () => {
				throw new Error('not implemented in fixture');
			},
			wrapForForcedInsecureSSL: (_, fn) => Promise.resolve(fn()),
		},
		cache: cache,
		repositories: { getOpenRemotes: async () => [] },
		hooks: {},
	};
}

async function main(): Promise<void> {
	console.log('@gitkraken/core-gitlens consumer fixture');
	console.log('-----------------------------------------');

	await check('manager constructs from a vanilla-Node runtime', () => {
		const manager = createIntegrationManager(buildRuntime());
		// `get` hands out interface-only views; the provider-apis-typed members of the classes behind them stay private.
		const providerModelsStayPrivate: 'getMyIssuesForReposResult' extends keyof GitHostIntegration ? false : true =
			true;
		const providerClientsStayPrivate: 'apis' extends keyof typeof manager ? false : true = true;
		assert.ok(manager);
		assert.equal(providerModelsStayPrivate, true);
		assert.equal(providerClientsStayPrivate, true);
		assert.equal(typeof manager.getConfigured, 'function');
		assert.equal(typeof manager.listPullRequestsPage, 'function');
		assert.equal(typeof manager.resolveRepository, 'function');
		assert.equal(typeof manager.dispose, 'function');
		assert.equal(manager.getSupportedFilters(GitCloudHostIntegrationId.AzureDevOps).issueStates, true);
		assert.equal(manager.getSupportedFilters(GitSelfManagedHostIntegrationId.AzureDevOpsServer).issueStates, true);
		if (false) {
			void manager.listIssuesPage({
				providerId: GitCloudHostIntegrationId.AzureDevOps,
				project: 'Project',
				state: 'closed',
			});
			void manager.listIssuesPage({
				providerId: GitSelfManagedHostIntegrationId.AzureDevOpsServer,
				domain: 'server.test',
				state: 'all',
			});
			// @ts-expect-error A scoped hierarchy selector is ambiguous without its provider.
			void manager.listOrgs({ connectionId: 'secondary' });
			// @ts-expect-error A self-managed hierarchy selector is ambiguous without its provider.
			void manager.listProjects({ domain: 'ghe.example.com' });
		}
		manager.dispose();
	});

	await check('consumer can read a GitHub diff and pin an inline review to both commits', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const target = {
			providerId: GitCloudHostIntegrationId.GitHub,
			connectionId: 'missing',
			expectedLogin: 'viewer',
			owner: 'org',
			repo: 'repo',
			number: 42,
			expectedNodeId: 'PR_42',
		};
		const options: PullRequestDiffOptions = {
			...target,
			baseSha: 'a'.repeat(40),
			headSha: 'b'.repeat(40),
			page: 1,
			perPage: 30,
		};
		const fileComment: PullRequestReviewFileComment = {
			subjectType: 'FILE',
			path: 'image.png',
			body: 'File feedback',
		};
		const review: PullRequestReviewWriteOptions = {
			...target,
			action: 'submit',
			event: 'comment',
			expectedBaseSha: options.baseSha,
			expectedHeadSha: options.headSha,
			comments: [fileComment, { path: 'file.ts', side: 'RIGHT', line: 1, body: 'Feedback' }],
		};
		try {
			const diff: PullRequestDiffResult = await manager.getPullRequestDiff(options);
			assert.deepEqual(diff, { ok: false, reason: 'no-connection' });
			assert.deepEqual(await manager.writePullRequestReview(review), { ok: false, reason: 'no-connection' });
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can use additive Azure Server PR scopes through the published API', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope: AzureServerPullRequestWriteScope = {
			providerId: GitSelfManagedHostIntegrationId.AzureDevOpsServer,
			connectionId: 'missing',
			baseUrl: 'https://server.test/tfs',
			collectionUrl: 'https://server.test/tfs/DefaultCollection',
			organizationId: 'fd62411b-0000-4000-8000-000000000001',
			organizationName: 'DefaultCollection',
			projectId: '12ba3e78-27d9-4ad4-82a2-4142734e75f0',
			repository: 'repo',
		};
		const services: AzurePullRequestCreateCapabilityOptions = {
			connectionId: 'missing',
			organization: 'org',
			project: 'project',
			repository: 'repo',
		};
		const servicesWrite: AzurePullRequestWriteOptions = {
			connectionId: services.connectionId,
			organization: services.organization,
			projectId: scope.projectId,
			repositoryId: '58650c76-e42c-4377-9ddd-8c2fdecabaa5',
			expectedAccountId: 'account',
			action: 'abandon',
			number: 42,
		};
		const organizationOf = (options: AzurePullRequestCreateCapabilityOptions | AzurePullRequestWriteOptions) =>
			options.organization;
		assert.equal(organizationOf(servicesWrite), organizationOf(services));
		try {
			assert.deepEqual(await manager.getAzurePullRequestCreateCapability(scope), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(await manager.resolveAzurePullRequestWriteTarget({ ...scope, number: 42 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(
				await manager.writeAzurePullRequest({
					...scope,
					repositoryId: '58650c76-e42c-4377-9ddd-8c2fdecabaa5',
					expectedAccountId: 'collection-user',
					action: 'edit',
					number: 42,
					title: 'Updated',
				}),
				{ ok: false, reason: 'no-connection' },
			);
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can use Bitbucket Cloud PR writes through the published API', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope: BitbucketPullRequestCreateCapabilityOptions = {
			providerId: GitCloudHostIntegrationId.Bitbucket,
			connectionId: 'missing',
			workspace: 'acme',
			repository: 'web',
		};
		const write: BitbucketPullRequestWriteOptions = {
			connectionId: scope.connectionId,
			expectedAccountId: '{5c3b62a1-8120-4f0c-a7bc-87800b9d6f70}',
			workspaceId: '{02b941e3-cfaa-40f9-9a58-cec53e20bdc3}',
			repositoryId: '{585074de-7b60-4fd1-81ed-e0bc7fafbda5}',
			action: 'merge',
			number: 42,
			strategy: 'squash',
			expectedSourceBranch: 'feature/123',
			expectedTargetBranch: 'main',
			expectedSourceSha: 'a'.repeat(40),
			expectedTargetSha: 'b'.repeat(40),
		};
		try {
			assert.deepEqual(await manager.getBitbucketPullRequestCreateCapability(scope), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(await manager.resolveBitbucketPullRequestWriteTarget({ ...scope, number: 42 }), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(await manager.writeBitbucketPullRequest(write), { ok: false, reason: 'no-connection' });
			const status: BitbucketPullRequestMergeStatusOptions = {
				connectionId: write.connectionId,
				expectedAccountId: write.expectedAccountId,
				workspaceId: write.workspaceId,
				repositoryId: write.repositoryId,
				number: 42,
				mergeTaskId: 'task',
				expectedSourceBranch: 'feature/123',
				expectedTargetBranch: 'main',
				expectedSourceSha: 'a'.repeat(40),
			};
			assert.deepEqual(await manager.getBitbucketPullRequestMergeStatus(status), {
				ok: false,
				reason: 'no-connection',
			});
			const release: BitbucketPullRequestWriteReleaseOptions = {
				connectionId: write.connectionId,
				expectedAccountId: write.expectedAccountId,
				workspaceId: write.workspaceId,
				repositoryId: write.repositoryId,
				action: 'merge',
				number: 42,
				attemptId: 'attempt',
			};
			assert.deepEqual(await manager.releaseBitbucketPullRequestWrite(release), {
				ok: false,
				reason: 'no-connection',
			});
			const heldAttemptOf = (result: BitbucketPullRequestWriteResult): string | undefined => {
				if (!result.ok) return result.unsettled?.attemptId;
				if (result.status !== 'pending') return undefined;

				// @ts-expect-error A held write is a read-only snapshot.
				result.unsettled.attemptId = 'forged';
				return result.unsettled.attemptId;
			};
			assert.equal(heldAttemptOf(await manager.writeBitbucketPullRequest(write)), undefined);
			const releasedNumberOf = (result: BitbucketPullRequestWriteReleaseResult): number | undefined => {
				if (!result.ok) return result.reason === 'conflict' ? result.pullRequest?.number : undefined;
				if (result.observed === 'no-open-pull-request') {
					// @ts-expect-error A release that saw no open pull request names none.
					return result.pullRequest?.number;
				}

				return result.pullRequest?.number;
			};
			assert.equal(releasedNumberOf(await manager.releaseBitbucketPullRequestWrite(release)), undefined);
			const heldAttemptOfRelease = (result: BitbucketPullRequestWriteReleaseResult): string | undefined =>
				result.ok ? undefined : result.unsettled?.attemptId;
			assert.equal(heldAttemptOfRelease(await manager.releaseBitbucketPullRequestWrite(release)), undefined);
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can use Bitbucket Data Center PR writes through the published API', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope: BitbucketServerPullRequestWriteScope = {
			providerId: GitSelfManagedHostIntegrationId.BitbucketServer,
			connectionId: 'missing',
			baseUrl: 'https://bitbucket.example.com/context',
			projectKey: 'PRJ',
			repositorySlug: 'web',
		};
		const write: BitbucketServerPullRequestWriteOptions = {
			...scope,
			expectedAccountId: '42',
			repositoryId: 7,
			action: 'merge',
			number: 1,
			expectedVersion: 3,
			strategy: 'squash',
			expectedSourceBranch: 'feature/123',
			expectedTargetBranch: 'main',
			expectedSourceSha: 'a'.repeat(40),
			expectedTargetSha: 'b'.repeat(40),
		};
		try {
			assert.deepEqual(await manager.getBitbucketServerPullRequestCreateCapability(scope), {
				ok: false,
				reason: 'no-connection',
			});
			assert.deepEqual(await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number: 1 }), {
				ok: false,
				reason: 'no-connection',
			});
			const vetoesOf = (result: BitbucketServerPullRequestWriteResult): number | undefined => {
				if (result.ok) return result.status === 'deleted' ? result.number : result.pullRequest.version;

				return result.vetoes?.length;
			};
			assert.equal(vetoesOf(await manager.writeBitbucketServerPullRequest(write)), undefined);
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can select a GitLab Self-Managed installation for issue writes', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope = {
			providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
			connectionId: 'missing',
			baseUrl: 'https://gitlab.example.test:8443/gitlab',
			expectedAccountId: '17',
		} as const satisfies GitLabIssueWriteScope;
		const address = { ...scope, project: 'group/repo', iid: '7', expectedIssueId: '2007' };
		const existing = {
			...scope,
			projectId: '202',
			expectedProjectPath: 'group/repo',
			iid: '7',
			expectedIssueId: '2007',
		};
		const edit: GitLabIssueWriteOptions = { ...existing, action: 'edit', title: 'Updated title' };
		try {
			for (const result of [
				await manager.getGitLabIssueCreateOptions({ ...scope, project: 'group/repo' }),
				await manager.getGitLabIssueWriteOptions(address),
				await manager.resolveGitLabIssueWriteTarget({ ...address, intent: 'delete' }),
				await manager.writeGitLabIssue(edit),
				await manager.deleteGitLabIssue(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'no-connection', mutationDispatched: false });
			}
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can use GitLab.com merge request writes through the published API', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope = {
			providerId: GitCloudHostIntegrationId.GitLab,
			connectionId: 'missing',
			baseUrl: 'https://gitlab.com',
			expectedAccountId: '17',
		} as const satisfies GitLabMergeRequestWriteScope;
		const address = { ...scope, project: 'group/repo', iid: '7', expectedMergeRequestId: '2007' };
		const existing = { ...scope, projectId: '202', iid: '7', expectedMergeRequestId: '2007' };
		const merge: GitLabMergeRequestWriteOptions = {
			...existing,
			action: 'merge',
			squash: false,
			expectedExecution: 'merge',
			expectedMergeMethod: 'merge',
			expectedRemovesSourceBranch: false,
			expectedSourceProjectId: '202',
			expectedSourceBranch: 'feature',
			expectedTargetBranch: 'main',
			expectedSourceSha: 'a'.repeat(40),
			expectedTargetSha: 'b'.repeat(40),
		};
		try {
			// KEEP: `no-connection` rather than `unsupported` is what shows the published factory wires in the writes.
			for (const result of [
				await manager.getGitLabMergeRequestCreateOptions({ ...scope, project: 'group/repo' }),
				await manager.getGitLabMergeRequestWriteOptions(address),
				await manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' }),
				await manager.writeGitLabMergeRequest(merge),
				await manager.deleteGitLabMergeRequest(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'no-connection', mutationDispatched: false });
			}
		} finally {
			manager.dispose();
		}
	});

	await check('consumer can address a Self-Managed merge request through the published API', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const scope = {
			providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
			connectionId: 'missing',
			baseUrl: 'https://gitlab.example.test/services/gitlab',
			expectedAccountId: '17',
		} as const satisfies GitLabMergeRequestWriteScope;
		const address = { ...scope, project: 'group/repo', iid: '7', expectedMergeRequestId: '2007' };
		const existing = { ...scope, projectId: '202', iid: '7', expectedMergeRequestId: '2007' };
		try {
			for (const result of [
				await manager.getGitLabMergeRequestCreateOptions({ ...scope, project: 'group/repo' }),
				await manager.getGitLabMergeRequestWriteOptions(address),
				await manager.resolveGitLabMergeRequestWriteTarget({ ...address, intent: 'merge' }),
				await manager.writeGitLabMergeRequest({ ...existing, action: 'edit', title: 'Updated title' }),
				await manager.deleteGitLabMergeRequest(existing),
			]) {
				assert.deepEqual(result, { ok: false, reason: 'no-connection', mutationDispatched: false });
			}
		} finally {
			manager.dispose();
		}
	});

	await check('manager exposes only neutral connection descriptors', () => {
		const manager = createIntegrationManager(buildRuntime());
		assert.deepEqual(manager.getConfigured(), []);
		manager.dispose();
	});

	await check('consumer matches Jira Data Center references through supported package exports', async () => {
		const runtime = buildRuntime();
		const connection = {
			tokenId: 'dc',
			provider: 'jiraServer',
			type: 'pat',
			domain: 'https://jira.example.com/jira',
		};
		runtime.account.getAccount = async () => ({ id: 'me' });
		runtime.account.fetchGkApi = async path =>
			new Response(
				JSON.stringify({
					data:
						path === 'v1/provider-tokens'
							? [connection]
							: {
									...connection,
									accessToken: 'test-pat',
									expiresIn: 3600,
									scopes: '',
								},
				}),
			);
		runtime.http.fetch = async input => {
			assert.equal(input.toString(), 'https://jira.example.com/jira/rest/api/2/project');
			return new Response(JSON.stringify([{ id: '100', key: 'PROJ', name: 'Project' }]), {
				headers: { 'content-type': 'application/json' },
			});
		};
		const manager = createIntegrationManager(runtime);
		try {
			await manager.refreshConnections();
			const options: GetAutolinkReferencesOptions = {
				providerId: IssuesSelfManagedHostIntegrationId.JiraServer,
				connectionId: 'dc',
			};
			const refs: RefSet | undefined = await manager.getAutolinkReferences(options);
			assert.ok(refs != null);
			assert.equal(
				getAutolinks('PROJ-12', [refs]).get('12')?.url,
				'https://jira.example.com/jira/browse/PROJ-12',
			);
			assert.equal(getAutolinks('PROJ-12 PROJ-13', [refs], { maxResults: 1 }).size, 1);
			assert.equal(getAutolinks('PROJ-12 PROJ-13', [refs]).size, 2);
			assert.equal(
				[...getBranchAutolinks('feature/PROJ_12', [refs]).values()][0]?.url,
				'https://jira.example.com/jira/browse/PROJ-12',
			);
		} finally {
			manager.dispose();
		}
	});

	await check('consumer reads the Linear workspace from each connection without hierarchy reads', async () => {
		const runtime = buildRuntime();
		runtime.account.getAccount = async () => ({ id: 'me' });
		const linearConnection = (tokenId: string) => ({
			tokenId: tokenId,
			provider: 'linear',
			type: 'oauth',
			domain: 'linear.app',
			accountName: 'person',
		});
		runtime.account.fetchGkApi = async path =>
			new Response(
				JSON.stringify({
					data:
						path === 'v1/provider-tokens'
							? [{ ...linearConnection('one'), secondaries: [linearConnection('two')] }]
							: {
									tokenId: path.split('/').pop(),
									accessToken: `token-${path.split('/').pop()}`,
									expiresIn: 3600,
									type: 'oauth',
									scopes: 'read',
								},
				}),
				{ status: 200 },
			);
		const authorizations: (string | null)[] = [];
		runtime.http.fetch = async (_url, init) => {
			const authorization = new Headers(init?.headers).get('authorization');
			authorizations.push(authorization);
			const organization =
				authorization === 'token-two' ? { id: 'org-two', name: 'Second' } : { id: 'org-one', name: 'First' };
			return new Response(JSON.stringify({ data: { organization: organization } }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		};
		const manager = createIntegrationManager(runtime);
		try {
			await manager.refreshConnections();
			assert.deepEqual(authorizations.sort(), ['token-one', 'token-two'], 'one lookup per connection token');
			const connections = new Map(manager.getConfigured(IssuesCloudHostIntegrationId.Linear).map(c => [c.id, c]));
			assert.equal(connections.get('one')?.resourceName, 'First');
			assert.equal(connections.get('one')?.resourceId, 'org-one');
			assert.equal(connections.get('two')?.resourceName, 'Second');
			assert.equal(connections.get('two')?.resourceId, 'org-two');
			assert.equal(connections.get('two')?.accountName, 'person');
		} finally {
			manager.dispose();
		}
	});

	await check('facade exports the domain normalizer used for connection selection', () => {
		assert.equal(hostFromDomain('https://ghe.example.com/api/v3/'), 'ghe.example.com');
		assert.equal(hostFromDomain('ghe.example.com:8443'), 'ghe.example.com:8443');
	});

	await check('internal integration services are not published package subpaths', async () => {
		for (const module of ['integrationService.js', 'extensionManager.js', 'managerContext.js']) {
			const internalSubpath = `@gitkraken/core-gitlens/plus/integrations/${module}`;
			await assert.rejects(
				import(internalSubpath),
				(error: unknown) => {
					assert.equal((error as NodeJS.ErrnoException).code, 'ERR_PACKAGE_PATH_NOT_EXPORTED');
					return true;
				},
				`${module} must remain unreachable through the public export map`,
			);
		}
	});

	await check("the GitLens extension's own manager factory is not a published export", async () => {
		const facadeSubpath = '@gitkraken/core-gitlens/plus/integrations/index.js';
		const facade: Record<string, unknown> = await import(facadeSubpath);
		const extensionFactoryStaysPrivate: 'createExtensionIntegrationManager' extends keyof typeof import('@gitkraken/core-gitlens/plus/integrations/index.js')
			? false
			: true = true;
		assert.equal(extensionFactoryStaysPrivate, true);
		assert.equal(typeof facade.createIntegrationManager, 'function');
		assert.equal('createExtensionIntegrationManager' in facade, false);
	});

	await check('a paged read reports an integer position for a fractional page', async () => {
		// `page.currentPage` is a 1-based POSITION, so a consumer keying its next-page request off it must never
		// be handed a value no read can be asked for again. Checked here rather than only in the unit tests
		// because this is the field Kepler persists and replays, and it crosses the package boundary: the
		// packaged artifact reported `2.7` verbatim before the reads normalized it.
		const manager = createIntegrationManager(buildRuntime());
		const pullRequests = await manager.listPullRequestsPage({
			providerId: GitCloudHostIntegrationId.GitHub,
			page: 2.7,
		});
		assert.equal(pullRequests.page.currentPage, 2);
		const repositories = await manager.listRepos({
			providerId: GitCloudHostIntegrationId.GitHub,
			org: 'acme',
			page: 3.9,
		});
		assert.equal(repositories.page.currentPage, 3);
		manager.dispose();
	});

	await check('repository resolution classifies malformed input without exposing provider clients', async () => {
		const manager = createIntegrationManager(buildRuntime());
		const result = await manager.resolveRepository({ remoteUrl: 'not a remote' });
		assert.deepEqual(result, { resolution: { status: 'invalid-remote-url' } });
		manager.dispose();
	});

	console.log('-----------------------------------------');
	if (failures.length > 0) {
		console.error(`FAIL — ${failures.length} check(s) failed:`);
		for (const f of failures) console.error(`  • ${f}`);
		process.exit(1);
	}
	console.log('PASS — public boundary holds for an external consumer.');
}

await main();
