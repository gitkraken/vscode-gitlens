import type { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider, RemoteProviderId } from '@gitlens/git/models/remoteProvider.js';
import { createRemoteProviderMatcher } from '@gitlens/git/remotes/matcher.js';
import { parseGitRemoteUrl } from '@gitlens/git/utils/remote.utils.js';
import type { ConfiguredIntegrationDescriptor } from '@gitlens/integrations/index.js';
import { escapeRegex } from '@gitlens/utils/string.js';
import type { RemotesConfigLike } from '../remotes/remoteProviderConfigs.js';
import { buildRemoteProviderConfigs, customRemoteTypeToProviderId } from '../remotes/remoteProviderConfigs.js';

export type RemoteHostType = 'GitHub' | 'GitLab' | 'BitbucketServer' | 'Gitea' | 'AzureDevOps' | 'Gerrit';

export type RemoteRuleVerification =
	| { status: 'ok'; provider: RemoteProvider }
	| { status: 'shadowed'; by: RemotesConfigLike; index: number }
	| { status: 'failed'; reason: 'no-provider' | 'wrong-type' | 'no-repo' };

export type RemoteRuleFailureReason = Extract<RemoteRuleVerification, { status: 'failed' }>['reason'];

const remoteHostTypes: readonly RemoteHostType[] = [
	'GitHub',
	'GitLab',
	'BitbucketServer',
	'Gitea',
	'AzureDevOps',
	'Gerrit',
];

const azureDevOpsPathRegex = /\/_git\//i;
const bitbucketServerPathRegex = /\/scm\//i;
const bitbucketServerContextPathRegex = /^(.+?)\/scm\/./i;
const portRegex = /:\d+$/;
const sshPortRegex = /^ssh:\/\/(?:[^/]*@)?(?:\[[^\]/]*\]|[^/:]*):(\d+)\//;

export function getRemoteHostTypes(remote: GitRemote): { types: RemoteHostType[]; hinted: number } {
	const hinted = new Set<RemoteHostType>();
	for (const { url } of remote.urls) {
		const path = `/${parseGitRemoteUrl(url)[2]}`;
		const sshPort = sshPortRegex.exec(url)?.[1];

		if (azureDevOpsPathRegex.test(path)) {
			hinted.add('AzureDevOps');
		}
		if (bitbucketServerPathRegex.test(path) || sshPort === '7999') {
			hinted.add('BitbucketServer');
		}
		if (sshPort === '29418') {
			hinted.add('Gerrit');
		}
	}

	return {
		types: [...remoteHostTypes.filter(t => hinted.has(t)), ...remoteHostTypes.filter(t => !hinted.has(t))],
		hinted: hinted.size,
	};
}

export function isLikelySshAlias(remote: GitRemote): boolean {
	const webHosts = new Set<string>();
	const sshHosts: string[] = [];
	for (const { url } of remote.urls) {
		const [scheme, domain] = parseGitRemoteUrl(url);
		if (!domain) continue;

		const host = domain.toLowerCase();
		if (isWebScheme(scheme)) {
			webHosts.add(host.replace(portRegex, ''));
		} else if (scheme === 'ssh://' || !scheme) {
			sshHosts.push(host);
		}
	}

	return sshHosts.some(h => !h.includes('.') && h !== 'localhost' && !h.startsWith('[') && !webHosts.has(h));
}

export function proposeRemoteRule(remote: GitRemote, type: RemoteHostType): RemotesConfigLike {
	if (type === 'BitbucketServer') {
		const regex = getBitbucketServerContextPathRegex(remote);
		if (regex != null) return { type: type, regex: regex };
	}

	const domain = remote.domain.toLowerCase();
	return { type: type, domain: isWebScheme(remote.scheme) ? domain : domain.replace(portRegex, '') };
}

export function verifyRemoteRule(
	remote: GitRemote,
	candidate: RemotesConfigLike,
	existing: readonly RemotesConfigLike[] | null | undefined,
	integrations: ConfiguredIntegrationDescriptor[] | undefined,
): RemoteRuleVerification {
	const providerId = customRemoteTypeToProviderId(candidate.type);
	const rules = existing ?? [];

	const effective = resolveRemoteProvider(remote, [...rules, candidate], integrations, providerId);
	if (typeof effective !== 'string') return { status: 'ok', provider: effective };

	const alone = resolveRemoteProvider(remote, [candidate], undefined, providerId);
	if (typeof alone === 'string') return { status: 'failed', reason: alone };

	for (let i = 0; i < rules.length; i++) {
		if (typeof resolveRemoteProvider(remote, [rules[i], candidate], undefined, providerId) === 'string') {
			return { status: 'shadowed', by: rules[i], index: i };
		}
	}

	return { status: 'failed', reason: effective };
}

function getBitbucketServerContextPathRegex(remote: GitRemote): string | undefined {
	for (const { url } of remote.urls) {
		const [scheme, domain, path] = parseGitRemoteUrl(url);
		if (!isWebScheme(scheme)) continue;

		const contextPath = bitbucketServerContextPathRegex.exec(path)?.[1];
		if (contextPath == null) continue;

		return `^(?:https?://)?(?:[^@/]+@)?(${escapeRegex(`${domain}/${contextPath}`)})/scm/(.+?)(?:\\.git)?/?$`;
	}

	return undefined;
}

function hasRepository(provider: RemoteProvider): boolean {
	if (provider.id === 'gerrit') return Boolean(provider.path);

	return Boolean(provider.owner && provider.repoName);
}

function isWebScheme(scheme: string | undefined): boolean {
	return scheme === 'https://' || scheme === 'http://';
}

function resolveRemoteProvider(
	remote: GitRemote,
	rules: RemotesConfigLike[],
	integrations: ConfiguredIntegrationDescriptor[] | undefined,
	providerId: RemoteProviderId | undefined,
): RemoteProvider | RemoteRuleFailureReason {
	const matcher = createRemoteProviderMatcher(buildRemoteProviderConfigs(rules, integrations));

	let result: RemoteProvider | undefined;
	for (const { url } of remote.urls) {
		const [scheme, domain, path] = parseGitRemoteUrl(url);
		const provider = matcher(url, domain, path, scheme);
		if (!provider?.domain) return 'no-provider';
		if (provider.id !== providerId) return 'wrong-type';
		if (!hasRepository(provider)) return 'no-repo';

		if (url === remote.url) {
			result ??= provider;
		}
	}

	return result ?? 'no-provider';
}
