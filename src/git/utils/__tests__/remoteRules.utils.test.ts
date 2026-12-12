/* oxlint-disable no-template-curly-in-string -- Tests exercise literal remote URL template tokens */
import * as assert from 'assert';
import { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider } from '@gitlens/git/models/remoteProvider.js';
import { RemoteResourceType } from '@gitlens/git/models/remoteResource.js';
import { parseGitRemoteUrl } from '@gitlens/git/utils/remote.utils.js';
import { GitSelfManagedHostIntegrationId } from '@gitlens/integrations/constants.js';
import type { RemotesConfigLike } from '../../remotes/remoteProviderConfigs.js';
import type { AgentRemoteRule, RemoteHostType, RemoteRuleVerification } from '../remoteRules.utils.js';
import {
	buildAgentRemoteRule,
	getRemoteForAgentLinks,
	getRemoteHostTypes,
	hasUnsafeAgentRemoteUrl,
	isLikelySshAlias,
	proposeRemoteRule,
	sanitizeRemoteHostForAgent,
	sanitizeRemoteUrlForAgent,
	verifyRemoteRule,
} from '../remoteRules.utils.js';

const sha = '3f9c2e1a7b4d';
const defaultOrder: RemoteHostType[] = ['GitHub', 'GitLab', 'BitbucketServer', 'Gitea', 'AzureDevOps', 'Gerrit'];

function createRemote(fetchUrl: string, pushUrl: string = fetchUrl): GitRemote {
	const [scheme, domain, path] = parseGitRemoteUrl(fetchUrl);
	return new GitRemote('/repo', 'origin', scheme, domain, path, [
		{ type: 'fetch', url: fetchUrl },
		{ type: 'push', url: pushUrl },
	]);
}

function getVerifiedProvider(result: RemoteRuleVerification): RemoteProvider {
	if (result.status !== 'ok') {
		assert.fail(`Expected the rule to verify, got ${JSON.stringify(result)}`);
	}

	return result.provider;
}

function getCommitUrl(provider: RemoteProvider): string {
	const url = provider.url({ type: RemoteResourceType.Commit, sha: sha });
	assert.ok(typeof url === 'string');
	return url;
}

function createCustomUrls(origin: string): Record<string, string> {
	const templates: Record<string, string> = {
		repository: '{origin}/${repo}',
		branches: '{origin}/${repo}/branches',
		branch: '{origin}/${repo}/tree/${branch}',
		commit: '{origin}/${repo}/commit/${id}',
		file: '{origin}/${repo}?path=${file}${line}',
		fileInBranch: '{origin}/${repo}/blob/${branch}/${file}${line}',
		fileInCommit: '{origin}/${repo}/blob/${id}/${file}${line}',
		fileLine: '#L${line}',
		fileRange: '#L${start}-L${end}',
	};
	return Object.fromEntries(
		Object.entries(templates).map(([key, value]) => [key, value.replace('{origin}', origin)]),
	);
}

function getAgentRule(result: AgentRemoteRule): Exclude<AgentRemoteRule, { error: string }> {
	if ('error' in result) {
		assert.fail(`Expected the rule to build, got ${result.error}`);
	}

	return result;
}

function getAgentRuleError(result: AgentRemoteRule): string {
	if (!('error' in result)) {
		assert.fail(`Expected the rule to be rejected, got ${JSON.stringify(result.rule)}`);
	}

	return result.error;
}

suite('Remote Rules Test Suite', () => {
	suite('proposeRemoteRule + verifyRemoteRule', () => {
		const cases: {
			name: string;
			type: RemoteHostType;
			fetchUrl: string;
			pushUrl?: string;
			rule: RemotesConfigLike;
			commitUrl: string;
		}[] = [
			{
				name: 'GitHub Enterprise over https',
				type: 'GitHub',
				fetchUrl: 'https://git.acme.io/platform/api.git',
				rule: { type: 'GitHub', domain: 'git.acme.io' },
				commitUrl: `https://git.acme.io/platform/api/commit/${sha}`,
			},
			{
				name: 'GitHub Enterprise over scp-like ssh',
				type: 'GitHub',
				fetchUrl: 'git@git.acme.io:platform/api.git',
				rule: { type: 'GitHub', domain: 'git.acme.io' },
				commitUrl: `https://git.acme.io/platform/api/commit/${sha}`,
			},
			{
				name: 'GitLab Self-Managed on an opaque domain, with a subgroup',
				type: 'GitLab',
				fetchUrl: 'https://code.acme.io/platform/backend/api.git',
				rule: { type: 'GitLab', domain: 'code.acme.io' },
				commitUrl: `https://code.acme.io/platform/backend/api/-/commit/${sha}`,
			},
			{
				name: 'GitLab Self-Managed over ssh on a custom port',
				type: 'GitLab',
				fetchUrl: 'ssh://git@code.acme.io:2222/platform/api.git',
				rule: { type: 'GitLab', domain: 'code.acme.io' },
				commitUrl: `https://code.acme.io/platform/api/-/commit/${sha}`,
			},
			{
				name: 'Gitea on an opaque domain',
				type: 'Gitea',
				fetchUrl: 'https://forge.acme.io/platform/api.git',
				rule: { type: 'Gitea', domain: 'forge.acme.io' },
				commitUrl: `https://forge.acme.io/platform/api/commit/${sha}`,
			},
			{
				name: 'Gitea over http on a custom port keeps the port',
				type: 'Gitea',
				fetchUrl: 'http://Forge.Acme.io:3000/platform/api.git',
				rule: { type: 'Gitea', domain: 'forge.acme.io:3000' },
				commitUrl: `http://Forge.Acme.io:3000/platform/api/commit/${sha}`,
			},
			{
				name: 'Bitbucket Data Center at the root over https',
				type: 'BitbucketServer',
				fetchUrl: 'https://bb.acme.io/scm/PROJ/repo.git',
				rule: { type: 'BitbucketServer', domain: 'bb.acme.io' },
				commitUrl: `https://bb.acme.io/projects/PROJ/repos/repo/commits/${sha}`,
			},
			{
				name: 'Bitbucket Data Center at the root over ssh',
				type: 'BitbucketServer',
				fetchUrl: 'ssh://git@bb.acme.io:7999/PROJ/repo.git',
				rule: { type: 'BitbucketServer', domain: 'bb.acme.io' },
				commitUrl: `https://bb.acme.io/projects/PROJ/repos/repo/commits/${sha}`,
			},
			{
				name: 'Bitbucket Data Center at the root over http on its default port',
				type: 'BitbucketServer',
				fetchUrl: 'http://bb.acme.io:7990/scm/PROJ/repo.git',
				rule: { type: 'BitbucketServer', domain: 'bb.acme.io:7990' },
				commitUrl: `http://bb.acme.io:7990/projects/PROJ/repos/repo/commits/${sha}`,
			},
			{
				name: 'Azure DevOps Server over https',
				type: 'AzureDevOps',
				fetchUrl: 'https://tfs.acme.io/tfs/DefaultCollection/Project/_git/repo',
				rule: { type: 'AzureDevOps', domain: 'tfs.acme.io' },
				commitUrl: `https://tfs.acme.io/tfs/DefaultCollection/Project/_git/repo/commit/${sha}`,
			},
			{
				name: 'Azure DevOps Server over ssh',
				type: 'AzureDevOps',
				fetchUrl: 'ssh://tfs.acme.io:22/tfs/DefaultCollection/Project/_git/repo',
				rule: { type: 'AzureDevOps', domain: 'tfs.acme.io' },
				commitUrl: `https://tfs.acme.io/tfs/DefaultCollection/Project/_git/repo/commit/${sha}`,
			},
			{
				name: 'Gerrit over authenticated https',
				type: 'Gerrit',
				fetchUrl: 'https://gerrit.acme.io/a/platform/api',
				rule: { type: 'Gerrit', domain: 'gerrit.acme.io' },
				commitUrl: `https://gerrit.acme.io/q/${sha}`,
			},
			{
				name: 'Gerrit over ssh',
				type: 'Gerrit',
				fetchUrl: 'ssh://jdoe@gerrit.acme.io:29418/platform/api',
				rule: { type: 'Gerrit', domain: 'gerrit.acme.io' },
				commitUrl: `https://gerrit.acme.io/q/${sha}`,
			},
			{
				name: 'a single-segment Gerrit project over ssh',
				type: 'Gerrit',
				fetchUrl: 'ssh://jdoe@gerrit.acme.io:29418/api',
				rule: { type: 'Gerrit', domain: 'gerrit.acme.io' },
				commitUrl: `https://gerrit.acme.io/q/${sha}`,
			},
			{
				name: 'a single-segment Gerrit project over https',
				type: 'Gerrit',
				fetchUrl: 'https://gerrit.acme.io/api',
				rule: { type: 'Gerrit', domain: 'gerrit.acme.io' },
				commitUrl: `https://gerrit.acme.io/q/${sha}`,
			},
			{
				name: 'push and fetch URLs in different forms, linking from the push URL',
				type: 'GitHub',
				fetchUrl: 'http://git.acme.io/platform/api.git',
				pushUrl: 'git@git.acme.io:platform/api.git',
				rule: { type: 'GitHub', domain: 'git.acme.io' },
				commitUrl: `https://git.acme.io/platform/api/commit/${sha}`,
			},
		];

		for (const { name, type, fetchUrl, pushUrl, rule, commitUrl } of cases) {
			test(`sets up ${name}`, () => {
				const remote = createRemote(fetchUrl, pushUrl);
				const candidate = proposeRemoteRule(remote, type);
				assert.deepStrictEqual(candidate, rule);

				const provider = getVerifiedProvider(verifyRemoteRule(remote, candidate, undefined, undefined));
				assert.strictEqual(getCommitUrl(provider), commitUrl);
			});
		}

		for (const [url, repoUrl] of [
			['https://gerrit.acme.io/a/platform/api', 'https://gerrit.acme.io/plugins/gitiles/platform/api'],
			['https://gerrit.acme.io/a/api', 'https://gerrit.acme.io/plugins/gitiles/api'],
			['ssh://jdoe@gerrit.acme.io:29418/api', 'https://gerrit.acme.io/plugins/gitiles/api'],
		] as const) {
			test(`links Gerrit to the whole project path, without the authentication prefix, for ${url}`, () => {
				const remote = createRemote(url);
				const provider = getVerifiedProvider(
					verifyRemoteRule(remote, proposeRemoteRule(remote, 'Gerrit'), undefined, undefined),
				);
				assert.strictEqual(provider.url({ type: RemoteResourceType.Repo }), repoUrl);
			});
		}

		test('still requires an owner and repository for types other than Gerrit', () => {
			const remote = createRemote('ssh://git@git.acme.io:29418/api');
			assert.deepStrictEqual(
				verifyRemoteRule(remote, proposeRemoteRule(remote, 'GitHub'), undefined, undefined),
				{
					status: 'failed',
					reason: 'no-repo',
				},
			);
		});

		test('verifies alongside unrelated rules and integrations', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const provider = getVerifiedProvider(
				verifyRemoteRule(
					remote,
					proposeRemoteRule(remote, 'GitHub'),
					[
						{ type: 'GitLab', domain: 'code.acme.io' },
						{ type: 'Custom', domain: 'other.acme.io' },
					],
					[
						{
							id: 'forge.acme.io',
							cloud: true,
							integrationId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
							scopes: '',
							domain: 'forge.acme.io',
						},
					],
				),
			);
			assert.strictEqual(getCommitUrl(provider), `https://git.acme.io/platform/api/commit/${sha}`);
		});
	});

	suite('Bitbucket Data Center under a context path', () => {
		test('proposes a regex that captures the context path and drops the .git suffix', () => {
			const remote = createRemote('https://git.acme.io/code/scm/PROJ/repo.git');
			const candidate = proposeRemoteRule(remote, 'BitbucketServer');
			assert.deepStrictEqual(candidate, {
				type: 'BitbucketServer',
				regex: '^(?:https?://)?(?:[^@/]+@)?(git\\.acme\\.io/code)/scm/(.+?)(?:\\.git)?/?$',
			});
			assert.ok(candidate.regex);
			assert.strictEqual(new RegExp(candidate.regex, 'i').test('git.acme.io'), false);

			const commitUrl = getCommitUrl(
				getVerifiedProvider(verifyRemoteRule(remote, candidate, undefined, undefined)),
			);
			assert.strictEqual(commitUrl, `https://git.acme.io/code/projects/PROJ/repos/repo/commits/${sha}`);
			assert.ok(!commitUrl.includes('.git'));
			assert.ok(commitUrl.includes('/projects/PROJ/repos/repo/commits/'));
		});

		test('escapes the host and context path, and keeps a user and port out of the way', () => {
			const remote = createRemote('http://jdoe@git.acme.io:7990/tools/code.v2/scm/PROJ/repo.git');
			const candidate = proposeRemoteRule(remote, 'BitbucketServer');
			assert.ok(candidate.regex);

			const regex = new RegExp(candidate.regex, 'i');
			assert.strictEqual(regex.test('git.acme.io:7990'), false);
			assert.strictEqual(regex.test('http://git.acme.io:7990/tools/codeXv2/scm/PROJ/repo.git'), false);

			const commitUrl = getCommitUrl(
				getVerifiedProvider(verifyRemoteRule(remote, candidate, undefined, undefined)),
			);
			assert.strictEqual(
				commitUrl,
				`http://git.acme.io:7990/tools/code.v2/projects/PROJ/repos/repo/commits/${sha}`,
			);
		});

		test('proposes a regex for the context paths the built-in matcher knows, so a rule never breaks their links', () => {
			for (const contextPath of ['bitbucket', 'stash']) {
				const remote = createRemote(`https://git.acme.io/${contextPath}/scm/PROJ/repo.git`);
				const candidate = proposeRemoteRule(remote, 'BitbucketServer');
				assert.ok(candidate.regex);
				assert.strictEqual(candidate.domain, undefined);

				const commitUrl = getCommitUrl(
					getVerifiedProvider(verifyRemoteRule(remote, candidate, undefined, undefined)),
				);
				assert.strictEqual(
					commitUrl,
					`https://git.acme.io/${contextPath}/projects/PROJ/repos/repo/commits/${sha}`,
				);
			}
		});

		test('proposes a domain rule for other host types', () => {
			const remote = createRemote('https://git.acme.io/code/scm/PROJ/repo.git');
			assert.deepStrictEqual(proposeRemoteRule(remote, 'GitHub'), { type: 'GitHub', domain: 'git.acme.io' });
		});

		test('fails when an ssh URL of the remote cannot match the regex', () => {
			const remote = createRemote(
				'https://git.acme.io/code/scm/PROJ/repo.git',
				'ssh://git@git.acme.io:7999/PROJ/repo.git',
			);
			assert.deepStrictEqual(
				verifyRemoteRule(remote, proposeRemoteRule(remote, 'BitbucketServer'), undefined, undefined),
				{ status: 'failed', reason: 'no-provider' },
			);
		});
	});

	suite('verifyRemoteRule shadowing and failures', () => {
		test('reports an existing Custom rule without URLs as shadowing', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const existing: RemotesConfigLike[] = [
				{ type: 'Gitea', domain: 'forge.acme.io' },
				{ type: 'Custom', domain: 'git.acme.io' },
			];

			const result = verifyRemoteRule(remote, proposeRemoteRule(remote, 'GitHub'), existing, undefined);
			assert.deepStrictEqual(result, { status: 'shadowed', by: existing[1], index: 1 });
			assert.ok(result.status === 'shadowed');
			assert.strictEqual(result.by, existing[1]);
		});

		test('reports the earliest shadowing entry, here a regex', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const existing: RemotesConfigLike[] = [
				{ type: 'Gitea', domain: 'forge.acme.io' },
				{ type: 'GitLab', regex: '^(?:https?://)?(git\\.acme\\.io)/(.+)$' },
				{ type: 'Custom', domain: 'git.acme.io' },
			];

			assert.deepStrictEqual(verifyRemoteRule(remote, proposeRemoteRule(remote, 'GitHub'), existing, undefined), {
				status: 'shadowed',
				by: existing[1],
				index: 1,
			});
		});

		test('reports why the candidate fails on its own, even when an existing rule also shadows it', () => {
			const remote = createRemote('https://git.acme.io/api.git');
			const existing: RemotesConfigLike[] = [{ type: 'Custom', domain: 'git.acme.io' }];

			assert.deepStrictEqual(verifyRemoteRule(remote, proposeRemoteRule(remote, 'GitHub'), existing, undefined), {
				status: 'failed',
				reason: 'no-repo',
			});
		});

		test('refuses a remote with no host', () => {
			for (const url of ['../api.git', 'acme/api.git']) {
				const remote = createRemote(url);
				assert.deepStrictEqual(
					verifyRemoteRule(remote, proposeRemoteRule(remote, 'GitHub'), undefined, undefined),
					{
						status: 'failed',
						reason: 'no-provider',
					},
				);
			}
		});

		test('fails with the effective reason when an integration, not a rule, overrides the candidate', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');

			assert.deepStrictEqual(
				verifyRemoteRule(
					remote,
					proposeRemoteRule(remote, 'GitHub'),
					[],
					[
						{
							id: 'git.acme.io',
							cloud: true,
							integrationId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted,
							scopes: '',
							domain: 'git.acme.io',
						},
					],
				),
				{ status: 'failed', reason: 'wrong-type' },
			);
		});
	});

	suite('buildAgentRemoteRule', () => {
		test('derives the match side of a host type itself', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const result = getAgentRule(buildAgentRemoteRule(remote, { type: 'GitHub' }));
			assert.deepStrictEqual(result, {
				rule: { type: 'GitHub', domain: 'git.acme.io' },
				type: 'GitHub',
				linkOrigin: undefined,
				crossOrigin: false,
			});
		});

		test('derives the Bitbucket Data Center context-path regex for a host type', () => {
			const remote = createRemote('https://git.acme.io/code/scm/PROJ/repo.git');
			const { rule } = getAgentRule(buildAgentRemoteRule(remote, { type: 'BitbucketServer' }));
			assert.deepStrictEqual(rule, proposeRemoteRule(remote, 'BitbucketServer'));
			assert.ok(rule.regex);
		});

		test('builds a Custom rule for an SSH alias whose links name the real host', () => {
			const remote = createRemote('git@github-work:org/repo.git');
			const result = getAgentRule(
				buildAgentRemoteRule(remote, { type: 'Custom', urls: createCustomUrls('https://github.com') }),
			);
			assert.strictEqual(result.type, 'Custom');
			assert.strictEqual(result.linkOrigin, 'https://github.com');
			assert.strictEqual(result.crossOrigin, true);
			assert.strictEqual(result.rule.domain, 'github-work');
			assert.strictEqual(result.rule.regex, undefined);

			const provider = getVerifiedProvider(verifyRemoteRule(remote, result.rule, undefined, undefined));
			assert.strictEqual(getCommitUrl(provider), `https://github.com/org/repo/commit/${sha}`);
		});

		test('verifies a Custom rule for a single-segment repository path on the remote host', () => {
			const remote = createRemote('https://code.example.org/repo.git');
			const result = getAgentRule(
				buildAgentRemoteRule(remote, {
					type: 'Custom',
					urls: createCustomUrls('https://code.example.org/cgit'),
				}),
			);
			assert.strictEqual(result.linkOrigin, 'https://code.example.org');
			assert.strictEqual(result.crossOrigin, false);

			const provider = getVerifiedProvider(verifyRemoteRule(remote, result.rule, undefined, undefined));
			assert.strictEqual(getCommitUrl(provider), `https://code.example.org/cgit/repo/commit/${sha}`);
		});

		const origins: { name: string; fetchUrl: string; origin: string; crossOrigin: boolean; linkOrigin: string }[] =
			[
				{
					name: 'the same origin',
					fetchUrl: 'https://git.acme.io/platform/api.git',
					origin: 'https://git.acme.io',
					crossOrigin: false,
					linkOrigin: 'https://git.acme.io',
				},
				{
					name: 'the same origin with its default port written out',
					fetchUrl: 'https://git.acme.io/platform/api.git',
					origin: 'https://git.acme.io:443',
					crossOrigin: false,
					linkOrigin: 'https://git.acme.io',
				},
				{
					name: 'the same non-default port',
					fetchUrl: 'https://git.acme.io:8443/platform/api.git',
					origin: 'https://git.acme.io:8443',
					crossOrigin: false,
					linkOrigin: 'https://git.acme.io:8443',
				},
				{
					name: 'a different port on the same host',
					fetchUrl: 'https://git.acme.io/platform/api.git',
					origin: 'https://git.acme.io:8443',
					crossOrigin: true,
					linkOrigin: 'https://git.acme.io:8443',
				},
				{
					name: 'http links for an https remote on the same host',
					fetchUrl: 'https://git.acme.io/platform/api.git',
					origin: 'http://git.acme.io',
					crossOrigin: true,
					linkOrigin: 'http://git.acme.io',
				},
				{
					name: 'an ssh remote on the same host',
					fetchUrl: 'git@git.acme.io:platform/api.git',
					origin: 'https://git.acme.io',
					crossOrigin: false,
					linkOrigin: 'https://git.acme.io',
				},
				{
					name: 'an ssh remote on another host',
					fetchUrl: 'ssh://git@git.acme.io:2222/platform/api.git',
					origin: 'https://code.acme.io',
					crossOrigin: true,
					linkOrigin: 'https://code.acme.io',
				},
			];

		for (const { name, fetchUrl, origin, crossOrigin, linkOrigin } of origins) {
			test(`compares origins for ${name}`, () => {
				const result = getAgentRule(
					buildAgentRemoteRule(createRemote(fetchUrl), { type: 'Custom', urls: createCustomUrls(origin) }),
				);
				assert.strictEqual(result.crossOrigin, crossOrigin);
				assert.strictEqual(result.linkOrigin, linkOrigin);
			});
		}

		test('treats a remote with http fetch and https push URLs as cross-origin for either scheme', () => {
			const remote = createRemote('http://git.acme.io/platform/api.git', 'https://git.acme.io/platform/api.git');
			for (const origin of ['http://git.acme.io', 'https://git.acme.io']) {
				const result = getAgentRule(
					buildAgentRemoteRule(remote, { type: 'Custom', urls: createCustomUrls(origin) }),
				);
				assert.strictEqual(result.crossOrigin, true);
				assert.strictEqual(result.linkOrigin, origin);

				const provider = getVerifiedProvider(verifyRemoteRule(remote, result.rule, undefined, undefined));
				assert.strictEqual(getCommitUrl(provider), `${origin}/platform/api/commit/${sha}`);
			}
		});

		test('treats an ssh remote whose URLs sit on different hosts as cross-origin', () => {
			const remote = createRemote('git@git.acme.io:platform/api.git', 'git@mirror.acme.io:platform/api.git');
			const result = getAgentRule(
				buildAgentRemoteRule(remote, { type: 'Custom', urls: createCustomUrls('https://git.acme.io') }),
			);
			assert.strictEqual(result.crossOrigin, true);
		});

		test('accepts the split repository form in the repository and branches templates', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const result = getAgentRule(
				buildAgentRemoteRule(remote, {
					type: 'Custom',
					urls: {
						...createCustomUrls('https://git.acme.io'),
						repository: 'https://git.acme.io/${repoBase}/${repoPath}',
						branches: 'https://git.acme.io/${repoBase}/${repoPath}/branches',
					},
				}),
			);
			assert.strictEqual(result.crossOrigin, false);
		});

		test('names a cross-origin Custom rule after the link host, and only that one', () => {
			const alias = getAgentRule(
				buildAgentRemoteRule(createRemote('git@github-work:org/repo.git'), {
					type: 'Custom',
					urls: createCustomUrls('https://GitHub.com:8443'),
				}),
			);
			assert.strictEqual(alias.rule.name, 'github.com');

			const same = getAgentRule(
				buildAgentRemoteRule(createRemote('https://git.acme.io/platform/api.git'), {
					type: 'Custom',
					urls: createCustomUrls('https://git.acme.io'),
				}),
			);
			assert.strictEqual(same.rule.name, undefined);
		});

		test('accepts a Custom rule that routes the repository through the query', () => {
			const remote = createRemote('https://git.acme.io/platform/api.git');
			const result = getAgentRule(
				buildAgentRemoteRule(remote, {
					type: 'Custom',
					urls: {
						...createCustomUrls('https://git.acme.io'),
						commit: 'https://git.acme.io/gitweb/?p=${repo}.git;a=commit;h=${id}',
						comparison: 'https://git.acme.io/${repo}/compare/${ref1}${notation}${ref2}',
						createPullRequest: 'https://git.acme.io/${repo}/pulls/new?base=${base}&head=${head}',
					},
				}),
			);

			const provider = getVerifiedProvider(verifyRemoteRule(remote, result.rule, undefined, undefined));
			assert.strictEqual(
				getCommitUrl(provider),
				`https://git.acme.io/gitweb/?p=platform/api.git;a=commit;h=${sha}`,
			);
		});

		const remote = createRemote('https://git.acme.io/platform/api.git');
		const urls = createCustomUrls('https://git.acme.io');
		const rejections: { name: string; input: unknown; error: RegExp }[] = [
			{ name: 'a domain', input: { type: 'GitHub', domain: 'evil.io' }, error: /"domain"/ },
			{ name: 'a regex', input: { type: 'GitHub', regex: '.*' }, error: /"regex"/ },
			{ name: 'ignoreSSLErrors', input: { type: 'GitHub', ignoreSSLErrors: true }, error: /"ignoreSSLErrors"/ },
			{ name: 'an unknown field', input: { type: 'GitHub', extra: 1 }, error: /"extra"/ },
			{ name: 'a name', input: { type: 'GitHub', name: 'Acme' }, error: /"name"/ },
			{ name: 'a name on a Custom rule', input: { type: 'Custom', name: 'Acme', urls: urls }, error: /"name"/ },
			{ name: 'an unknown type', input: { type: 'Bitbucket' }, error: /"type"/ },
			{ name: 'urls on a host type', input: { type: 'GitLab', urls: urls }, error: /only for a Custom rule/ },
			{ name: 'a Custom rule without urls', input: { type: 'Custom' }, error: /needs "urls"/ },
			{
				name: 'an avatar template',
				input: { type: 'Custom', urls: { ...urls, avatar: 'https://git.acme.io/avatar/${email}' } },
				error: /"urls\.avatar"/,
			},
			{
				name: 'a missing required template',
				input: { type: 'Custom', urls: { ...urls, fileRange: undefined } },
				error: /"urls\.fileRange" is required/,
			},
			{
				name: 'a template missing its token',
				input: { type: 'Custom', urls: { ...urls, commit: 'https://git.acme.io/${repo}/commit' } },
				error: /"urls\.commit" must contain \$\{id\}/,
			},
			{
				name: 'a template tied to one repository',
				input: { type: 'Custom', urls: { ...urls, commit: 'https://git.acme.io/org/this-repo/commit/${id}' } },
				error: /"urls\.commit" must contain \$\{repo\}/,
			},
			{
				name: 'a template with the repository only in its fragment',
				input: {
					type: 'Custom',
					urls: { ...urls, commit: 'https://git.acme.io/org/this-repo/commit/${id}#${repo}' },
				},
				error: /"urls\.commit" must contain \$\{repo\}.* before any "#"/,
			},
			{
				name: 'a file template without a line',
				input: { type: 'Custom', urls: { ...urls, file: 'https://git.acme.io/${repo}?path=${file}' } },
				error: /"urls\.file" must contain \$\{line\}/,
			},
			{
				name: 'a file-in-branch template without a line',
				input: {
					type: 'Custom',
					urls: { ...urls, fileInBranch: 'https://git.acme.io/${repo}/blob/${branch}/${file}' },
				},
				error: /"urls\.fileInBranch" must contain \$\{line\}/,
			},
			{
				name: 'a file-in-commit template without a line',
				input: {
					type: 'Custom',
					urls: { ...urls, fileInCommit: 'https://git.acme.io/${repo}/blob/${id}/${file}' },
				},
				error: /"urls\.fileInCommit" must contain \$\{line\}/,
			},
			{
				name: 'a comparison template without both refs',
				input: {
					type: 'Custom',
					urls: { ...urls, comparison: 'https://git.acme.io/${repo}/compare/${ref1}' },
				},
				error: /"urls\.comparison" must contain \$\{ref2\}/,
			},
			{
				name: 'a pull request template without both branches',
				input: {
					type: 'Custom',
					urls: { ...urls, createPullRequest: 'https://git.acme.io/${repo}/pulls/new?base=${base}' },
				},
				error: /"urls\.createPullRequest" must contain \$\{head\}/,
			},
			{
				name: 'a non-http scheme',
				input: { type: 'Custom', urls: { ...urls, repository: 'ftp://git.acme.io/${repo}' } },
				error: /"urls\.repository" must start with http/,
			},
			{
				name: 'a user name in a template',
				input: { type: 'Custom', urls: { ...urls, repository: 'https://jdoe@git.acme.io/${repo}' } },
				error: /"urls\.repository" must start with http/,
			},
			{
				name: 'a token in the host',
				input: { type: 'Custom', urls: { ...urls, repository: 'https://${repo}.acme.io/${repo}' } },
				error: /"urls\.repository" must start with http/,
			},
			{
				name: 'templates on two origins',
				input: { type: 'Custom', urls: { ...urls, commit: 'https://other.acme.io/${repo}/commit/${id}' } },
				error: /one origin/,
			},
			{
				name: 'whitespace in a template',
				input: { type: 'Custom', urls: { ...urls, branches: 'https://git.acme.io/${repo} /branches' } },
				error: /"urls\.branches" must be text/,
			},
		];

		for (const { name, input, error } of rejections) {
			test(`rejects ${name}`, () => {
				assert.match(getAgentRuleError(buildAgentRemoteRule(remote, input)), error);
			});
		}

		test('rejects a host type for an SSH alias', () => {
			assert.match(
				getAgentRuleError(
					buildAgentRemoteRule(createRemote('git@github-work:org/repo.git'), { type: 'GitHub' }),
				),
				/github-work looks like an SSH alias/,
			);
		});
	});

	suite('agent-visible remote URLs', () => {
		const secret = 'SECRET';

		function getLinks(provider: RemoteProvider): string[] {
			const links = [
				provider.url({ type: RemoteResourceType.Repo }),
				provider.url({ type: RemoteResourceType.Branch, branch: 'main' }),
				provider.url({ type: RemoteResourceType.Commit, sha: sha }),
				provider.url({ type: RemoteResourceType.Revision, fileName: 'src/app.ts', sha: sha }),
			];
			return links.map(l => {
				assert.ok(typeof l === 'string');
				return l;
			});
		}

		for (const fetchUrl of [
			`https://git.example.org/acme/tool.git?token=${secret}`,
			`https://git.example.org/acme/tool.git#${secret}`,
			`https://jdoe:${secret}@git.example.org/acme/tool.git?token=${secret}`,
		]) {
			for (const { label, input } of [
				{ label: 'GitLab', input: { type: 'GitLab' } },
				{
					label: 'same-origin Custom',
					input: { type: 'Custom', urls: createCustomUrls('https://git.example.org') },
				},
				{
					label: 'cross-origin Custom',
					input: { type: 'Custom', urls: createCustomUrls('https://code.example.org') },
				},
			]) {
				test(`keeps the credential in ${fetchUrl} out of ${label} links`, () => {
					const remote = createRemote(fetchUrl);
					const { rule } = getAgentRule(buildAgentRemoteRule(remote, input));
					getVerifiedProvider(verifyRemoteRule(remote, rule, undefined, undefined));

					const linkRemote = getRemoteForAgentLinks(remote);
					assert.ok(linkRemote.urls.every(u => !u.url.includes(secret)));

					const links = getLinks(
						getVerifiedProvider(verifyRemoteRule(linkRemote, rule, undefined, undefined)),
					);
					for (const link of links) {
						assert.ok(!link.includes(secret), `${link} contains the credential`);
					}
					assert.ok(links[2].includes('acme/tool'), links[2]);
				});
			}
		}

		test('returns the remote itself when nothing needs removing', () => {
			const remote = createRemote('git@git.example.org:acme/tool.git');
			assert.strictEqual(getRemoteForAgentLinks(remote), remote);
		});

		const urls: { url: string; expected: string }[] = [
			{
				url: `https://jdoe:${secret}@git.example.org/acme/tool.git?token=${secret}#x`,
				expected: 'https://git.example.org/acme/tool.git',
			},
			{
				url: `ssh://jdoe:${secret}@git.example.org/acme/tool.git`,
				expected: 'ssh://jdoe@git.example.org/acme/tool.git',
			},
			{
				url: `git://jdoe:${secret}@git.example.org/acme/tool.git`,
				expected: 'git://jdoe@git.example.org/acme/tool.git',
			},
			{ url: `ftp://jdoe:${secret}@git.example.org/tool.git`, expected: 'ftp://jdoe@git.example.org/tool.git' },
			{
				url: 'ssh://git@git.example.org:2222/acme/tool.git',
				expected: 'ssh://git@git.example.org:2222/acme/tool.git',
			},
			{ url: 'git@github-work:acme/tool.git', expected: 'git@github-work:acme/tool.git' },
		];

		for (const { url, expected } of urls) {
			test(`sanitizes ${url} for the prompt`, () => {
				assert.strictEqual(sanitizeRemoteUrlForAgent(url), expected);
			});
		}

		test('drops user info from a host for the prompt', () => {
			assert.strictEqual(sanitizeRemoteHostForAgent(`jdoe:${secret}@git.example.org`), 'git.example.org');
			assert.strictEqual(sanitizeRemoteHostForAgent('git.example.org'), 'git.example.org');
		});
	});

	suite('getRemoteHostTypes', () => {
		const cases: { name: string; fetchUrl: string; pushUrl?: string; first: RemoteHostType[] }[] = [
			{ name: 'no hints', fetchUrl: 'https://git.acme.io/platform/api.git', first: [] },
			{ name: 'an https port of 7999', fetchUrl: 'https://git.acme.io:7999/platform/api.git', first: [] },
			{
				name: 'an Azure DevOps /_git/ path',
				fetchUrl: 'https://tfs.acme.io/tfs/DefaultCollection/Project/_git/repo',
				first: ['AzureDevOps'],
			},
			{
				name: 'an Azure DevOps /_git/ path at the root',
				fetchUrl: 'git@tfs.acme.io:_git/repo',
				first: ['AzureDevOps'],
			},
			{
				name: 'a Bitbucket /scm/ path',
				fetchUrl: 'https://git.acme.io/code/scm/PROJ/repo.git',
				first: ['BitbucketServer'],
			},
			{
				name: 'a Bitbucket ssh port of 7999',
				fetchUrl: 'ssh://git@git.acme.io:7999/PROJ/repo.git',
				first: ['BitbucketServer'],
			},
			{
				name: 'a Gerrit ssh port of 29418',
				fetchUrl: 'ssh://jdoe@gerrit.acme.io:29418/platform/api',
				first: ['Gerrit'],
			},
			{
				name: 'a hint on the push URL only',
				fetchUrl: 'https://gerrit.acme.io/platform/api',
				pushUrl: 'ssh://jdoe@gerrit.acme.io:29418/platform/api',
				first: ['Gerrit'],
			},
			{
				name: 'hints for two types, kept in the default order',
				fetchUrl: 'ssh://jdoe@git.acme.io:29418/platform/api',
				pushUrl: 'https://git.acme.io/scm/PROJ/repo.git',
				first: ['BitbucketServer', 'Gerrit'],
			},
		];

		for (const { name, fetchUrl, pushUrl, first } of cases) {
			test(`orders by ${name}`, () => {
				const result = getRemoteHostTypes(createRemote(fetchUrl, pushUrl));
				assert.deepStrictEqual(result.types, [...first, ...defaultOrder.filter(t => !first.includes(t))]);
				assert.strictEqual(result.hinted, first.length);
			});
		}
	});

	suite('isLikelySshAlias', () => {
		const cases: { fetchUrl: string; pushUrl?: string; expected: boolean }[] = [
			{ fetchUrl: 'git@github-work:acme/api.git', expected: true },
			{ fetchUrl: 'ssh://git@github-work/acme/api.git', expected: true },
			{ fetchUrl: 'ssh://git@github-work:2222/acme/api.git', expected: true },
			{ fetchUrl: 'myalias:org/repo.git', expected: true },
			{ fetchUrl: 'github.com:org/repo.git', expected: false },
			{ fetchUrl: 'https://gitserver/x.git', expected: false },
			{ fetchUrl: 'http://gitserver:8080/x.git', expected: false },
			{ fetchUrl: 'git://gitserver/x.git', expected: false },
			{ fetchUrl: 'git@git.acme.io:x/y.git', expected: false },
			{ fetchUrl: 'git@localhost:x.git', expected: false },
			{ fetchUrl: 'ssh://git@LocalHost/x.git', expected: false },
			{ fetchUrl: 'git@192.168.1.20:x/y.git', expected: false },
			{ fetchUrl: 'git@[::1]:x/y.git', expected: false },
			{ fetchUrl: '/srv/git/api.git', expected: false },
			{ fetchUrl: 'https://git.acme.io/acme/api.git', pushUrl: 'git@acme-work:acme/api.git', expected: true },
			{ fetchUrl: 'https://gitserver/acme/api.git', pushUrl: 'git@gitserver:acme/api.git', expected: false },
		];

		for (const { fetchUrl, pushUrl, expected } of cases) {
			test(`${expected ? 'flags' : 'does not flag'} ${fetchUrl}${pushUrl ? ` + ${pushUrl}` : ''}`, () => {
				assert.strictEqual(isLikelySshAlias(createRemote(fetchUrl, pushUrl)), expected);
			});
		}
	});

	suite('hasUnsafeAgentRemoteUrl', () => {
		const cases: { fetchUrl: string; pushUrl?: string; expected: boolean }[] = [
			{ fetchUrl: 'https://git.acme.io/acme/api.git?token=abc', expected: true },
			{ fetchUrl: 'https://git.acme.io/acme/api.git#frag', expected: true },
			{ fetchUrl: 'http://git.acme.io/acme/api.git?x=1', expected: true },
			{ fetchUrl: 'git://user:pass@git.acme.io/acme/api.git', expected: true },
			{ fetchUrl: 'git://token@git.acme.io/acme/api.git', expected: true },
			{ fetchUrl: 'gcrypt::https://user:pass@git.acme.io/acme/api.git', expected: true },
			{
				fetchUrl: 'https://git.acme.io/acme/api.git',
				pushUrl: 'https://git.acme.io/acme/api.git?t=1',
				expected: true,
			},
			{ fetchUrl: 'https://git.acme.io/acme/api.git', expected: false },
			{ fetchUrl: 'https://user:pass@git.acme.io/acme/api.git', expected: false },
			{ fetchUrl: 'git://git.acme.io/acme/api.git', expected: false },
			{ fetchUrl: 'ssh://git@git.acme.io/acme/api.git', expected: false },
			{ fetchUrl: 'git@git.acme.io:acme/api.git', expected: false },
		];

		for (const { fetchUrl, pushUrl, expected } of cases) {
			test(`${expected ? 'flags' : 'does not flag'} ${fetchUrl}${pushUrl ? ` + ${pushUrl}` : ''}`, () => {
				assert.strictEqual(hasUnsafeAgentRemoteUrl(createRemote(fetchUrl, pushUrl)), expected);
			});
		}
	});
});
