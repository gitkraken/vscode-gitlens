import { GitRemote } from '@gitlens/git/models/remote.js';
import type { RemoteProvider, RemoteProviderId, RemotesUrlsConfig } from '@gitlens/git/models/remoteProvider.js';
import { createRemoteProviderMatcher } from '@gitlens/git/remotes/matcher.js';
import { parseGitRemoteUrl } from '@gitlens/git/utils/remote.utils.js';
import type { ConfiguredIntegrationDescriptor } from '@gitlens/integrations/index.js';
import { escapeRegex, getTokensFromTemplate } from '@gitlens/utils/string.js';
import type { RemotesConfigLike } from '../remotes/remoteProviderConfigs.js';
import { buildRemoteProviderConfigs, customRemoteTypeToProviderId } from '../remotes/remoteProviderConfigs.js';

export type RemoteHostType = 'GitHub' | 'GitLab' | 'BitbucketServer' | 'Gitea' | 'AzureDevOps' | 'Gerrit';

export type AgentRemoteRuleType = RemoteHostType | 'Custom';

export type AgentRemoteRule =
	| {
			readonly rule: RemotesConfigLike;
			readonly type: AgentRemoteRuleType;
			readonly linkOrigin: string | undefined;
			readonly crossOrigin: boolean;
	  }
	| { readonly error: string };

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

type AgentUrlTemplateKey = Exclude<keyof RemotesUrlsConfig, 'avatar'>;

const agentRuleKeys: ReadonlySet<string> = new Set(['type', 'urls']);

const agentUrlTemplateTokens: Record<AgentUrlTemplateKey, readonly string[]> = {
	repository: [],
	branches: [],
	branch: ['branch'],
	commit: ['id'],
	file: ['file', 'line'],
	fileInBranch: ['file', 'branch', 'line'],
	fileInCommit: ['file', 'id', 'line'],
	fileLine: ['line'],
	fileRange: ['start', 'end'],
	comparison: ['ref1', 'ref2'],
	createPullRequest: ['base', 'head'],
};

const agentOptionalUrlTemplateKeys: ReadonlySet<string> = new Set(['comparison', 'createPullRequest']);
const agentFragmentUrlTemplateKeys: ReadonlySet<string> = new Set(['fileLine', 'fileRange']);

const agentUrlTemplateMaxLength = 2048;
const whitespaceOrControlCharRegex = /[\s\p{Cc}]/u;
const urlTemplateOriginRegex = /^(https?):\/\/([a-z0-9_.-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?\//i;

const azureDevOpsPathRegex = /\/_git\//i;
const bitbucketServerPathRegex = /\/scm\//i;
const bitbucketServerContextPathRegex = /^(.+?)\/scm\/./i;
const portRegex = /:\d+$/;
const hostPortRegex = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/;
const hostUserInfoRegex = /^.*@/;
const webUrlUserInfoRegex = /^(https?:\/\/)[^/?#]*@/i;
const urlPasswordRegex = /^([a-z][a-z0-9+.-]*:\/\/[^/@:]*):[^/@]*@/i;
const urlQueryOrFragmentRegex = /[?#].*$/;
const webUrlRegex = /^https?:\/\//i;
const gitUrlUserInfoRegex = /^git:\/\/[^/]*@/i;
const transportHelperUrlRegex = /^[a-z0-9][a-z0-9+.-]*::/i;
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

export function hasUnsafeAgentRemoteUrl(remote: GitRemote): boolean {
	return remote.urls.some(({ url }) =>
		webUrlRegex.test(url)
			? urlQueryOrFragmentRegex.test(url)
			: gitUrlUserInfoRegex.test(url) || transportHelperUrlRegex.test(url),
	);
}

export function getRemoteForAgentLinks(remote: GitRemote): GitRemote {
	const urls = remote.urls.map(u => ({
		type: u.type,
		url: webUrlRegex.test(u.url) ? sanitizeRemoteUrlForAgent(u.url) : u.url,
	}));
	if (urls.every((u, i) => u.url === remote.urls[i].url)) return remote;

	const [scheme, domain, path] = parseGitRemoteUrl(urls[0]?.url ?? '');
	return new GitRemote(remote.repoPath, remote.name, scheme, domain, path, urls, undefined, remote.default);
}

export function sanitizeRemoteUrlForAgent(url: string): string {
	if (webUrlRegex.test(url)) {
		return url.replace(webUrlUserInfoRegex, '$1').replace(urlQueryOrFragmentRegex, '');
	}

	return url.replace(urlPasswordRegex, '$1@');
}

export function sanitizeRemoteHostForAgent(domain: string): string {
	return domain.replace(hostUserInfoRegex, '');
}

function getRemoteUrlOrigin(url: string): { readonly web: boolean; readonly value: string } | undefined {
	const [scheme, domain] = parseGitRemoteUrl(url);
	if (!domain) return undefined;

	if (isWebScheme(scheme)) {
		const match = hostPortRegex.exec(domain);
		if (match == null) return undefined;

		return { web: true, value: getUrlTemplateOrigin(scheme.slice(0, -3), match[1], match[2]) };
	}

	return { web: false, value: sanitizeRemoteHostForAgent(domain).replace(portRegex, '').toLowerCase() };
}

export function proposeRemoteRule(remote: GitRemote, type: RemoteHostType): RemotesConfigLike {
	if (type === 'BitbucketServer') {
		const regex = getBitbucketServerContextPathRegex(remote);
		if (regex != null) return { type: type, regex: regex };
	}

	return { type: type, domain: getRemoteRuleDomain(remote) };
}

export function buildAgentRemoteRule(
	remote: GitRemote,
	input: unknown,
	options?: { isRealHost?: boolean },
): AgentRemoteRule {
	if (input == null || typeof input !== 'object' || Array.isArray(input)) {
		return { error: 'The rule must be a JSON object.' };
	}

	const fields = input as Record<string, unknown>;
	for (const key of Object.keys(fields)) {
		if (!agentRuleKeys.has(key)) {
			return {
				error: `The rule can't set "${key}": GitLens sets the domain itself; send only type and urls.`,
			};
		}
	}

	const { type, urls } = fields;
	if (typeof type !== 'string' || (type !== 'Custom' && !remoteHostTypes.includes(type as RemoteHostType))) {
		return { error: `"type" must be one of ${[...remoteHostTypes, 'Custom'].join(', ')}.` };
	}

	if (type !== 'Custom') {
		if (urls !== undefined) {
			return { error: `"urls" is only for a Custom rule; GitLens builds the URLs for ${type} itself.` };
		}
		if (!options?.isRealHost && isLikelySshAlias(remote)) {
			return {
				error: `${getRemoteRuleDomain(remote)} looks like an SSH alias; send a Custom rule whose templates name the real host.`,
			};
		}

		return {
			rule: proposeRemoteRule(remote, type as RemoteHostType),
			type: type as RemoteHostType,
			linkOrigin: undefined,
			crossOrigin: false,
		};
	}

	const templates = buildAgentUrlTemplates(urls);
	if ('error' in templates) return templates;

	const crossOrigin = isCrossOrigin(remote, templates.origin, templates.host);
	const rule: RemotesConfigLike = {
		type: 'Custom',
		domain: getRemoteRuleDomain(remote),
		...(crossOrigin ? { name: templates.host } : {}),
		urls: templates.urls,
	};

	return { rule: rule, type: 'Custom', linkOrigin: templates.origin, crossOrigin: crossOrigin };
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

function buildAgentUrlTemplates(
	input: unknown,
): { readonly urls: RemotesUrlsConfig; readonly origin: string; readonly host: string } | { readonly error: string } {
	if (input == null || typeof input !== 'object' || Array.isArray(input)) {
		return { error: 'A Custom rule needs "urls", a JSON object of URL templates.' };
	}

	const values = input as Record<string, unknown>;
	for (const key of Object.keys(values)) {
		if (key === 'avatar') {
			return {
				error: '"urls.avatar" is not allowed: it would send the email address of every commit author to the host.',
			};
		}
		if (!Object.hasOwn(agentUrlTemplateTokens, key)) {
			return {
				error: `"urls.${key}" is not a URL template GitLens knows; use ${Object.keys(agentUrlTemplateTokens).join(', ')}.`,
			};
		}
	}

	const urls: Partial<Record<AgentUrlTemplateKey, string>> = {};
	let origin: { readonly key: string; readonly value: string; readonly host: string } | undefined;
	for (const [key, tokens] of Object.entries(agentUrlTemplateTokens) as [AgentUrlTemplateKey, readonly string[]][]) {
		const template = values[key];
		if (template === undefined) {
			if (agentOptionalUrlTemplateKeys.has(key)) continue;

			return { error: `"urls.${key}" is required for a Custom rule.` };
		}

		if (
			typeof template !== 'string' ||
			!template ||
			template.length > agentUrlTemplateMaxLength ||
			whitespaceOrControlCharRegex.test(template)
		) {
			return {
				error: `"urls.${key}" must be text of at most ${agentUrlTemplateMaxLength} characters, with no spaces or control characters.`,
			};
		}

		if (agentFragmentUrlTemplateKeys.has(key)) {
			if (template.includes('://')) {
				return { error: `"urls.${key}" must be a fragment like "#L\${line}", not a full URL.` };
			}
		} else {
			const match = urlTemplateOriginRegex.exec(template);
			if (match == null) {
				return {
					error: `"urls.${key}" must start with http:// or https:// and a literal host (no user name, no \${...}), followed by "/".`,
				};
			}

			const [, scheme, host, port] = match;
			const value = getUrlTemplateOrigin(scheme, host, port);
			if (origin == null) {
				origin = { key: key, value: value, host: host.toLowerCase() };
			} else if (value !== origin.value) {
				return {
					error: `Every URL template must be on one origin: "urls.${key}" is on ${value}, but "urls.${origin.key}" is on ${origin.value}.`,
				};
			}
		}

		const keys = new Set(getTokensFromTemplate(template).map(t => t.key));
		const missing = tokens.find(t => !keys.has(t) && !keys.has(`${t}_encoded`));
		if (missing != null) {
			return { error: `"urls.${key}" must contain \${${missing}}.` };
		}

		if (!agentFragmentUrlTemplateKeys.has(key)) {
			const beforeFragment = new Set(getTokensFromTemplate(template.split('#', 1)[0]).map(t => t.key));
			const hasRepo = (name: string): boolean =>
				beforeFragment.has(name) || beforeFragment.has(`${name}_encoded`);
			if (!hasRepo('repo') && !(hasRepo('repoBase') && hasRepo('repoPath'))) {
				return {
					error: `"urls.${key}" must contain \${repo} (or both \${repoBase} and \${repoPath}) before any "#", so the rule works for every repository on the host, not just one.`,
				};
			}
		}

		urls[key] = template;
	}

	if (origin == null) return { error: 'A Custom rule needs "urls", a JSON object of URL templates.' };

	return { urls: urls as RemotesUrlsConfig, origin: origin.value, host: origin.host };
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

function getRemoteRuleDomain(remote: GitRemote): string {
	const domain = remote.domain.toLowerCase();
	return isWebScheme(remote.scheme) ? domain : domain.replace(portRegex, '');
}

function getUrlTemplateOrigin(scheme: string, host: string, port: string | undefined): string {
	const protocol = scheme.toLowerCase();
	const defaultPort = protocol === 'https' ? '443' : '80';
	return `${protocol}://${host.toLowerCase()}${port != null && port !== defaultPort ? `:${port}` : ''}`;
}

function isCrossOrigin(remote: GitRemote, linkOrigin: string, linkHost: string): boolean {
	const origins = remote.urls.map(u => getRemoteUrlOrigin(u.url)).filter(o => o != null);
	if (!origins.length) return true;

	const web = origins.filter(o => o.web);
	if (web.length) return !web.every(o => o.value === linkOrigin);

	return !origins.every(o => o.value === linkHost);
}

function hasRepository(provider: RemoteProvider): boolean {
	if (provider.id === 'gerrit' || provider.id === 'custom') return Boolean(provider.path);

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
