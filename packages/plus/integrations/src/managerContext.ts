import type { Account } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type { Issue } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type { PullRequest } from '@gitlens/git/models/pullRequest.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import type { ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { CacheController } from '@gitlens/utils/promiseCache.js';
import type {
	AccountProvider,
	ConfigProvider,
	HttpProvider,
	IntegrationCacheProvider,
	IntegrationServiceContext,
	IntegrationServiceHooks,
	IntegrationStorageProvider,
	RepositoriesProvider,
} from './context.js';
import type { IntegrationCacheDescriptor } from './models/publicIntegration.js';

/** A cached provider value, which may still be resolving. */
export type IntegrationManagerCacheResult<T> = Promise<T | undefined> | T | undefined;

/** Produces an account value on a cache miss. */
export type IntegrationManagerCacheLoader<T> = (cacheable: CacheController) => {
	value: IntegrationManagerCacheResult<T>;
	expiresAt?: number;
};

/** The integration identity supplied to the consumer-owned account cache. */
export type IntegrationAccountCacheDescriptor = IntegrationCacheDescriptor;

/** Cache controls attached to a provider account lookup. */
export interface IntegrationManagerCacheOptions {
	readonly connectionId?: string;
	readonly etag?: string;
	readonly expiryOverride?: boolean | number;
	readonly expireOnError?: boolean;
}

/**
 * Optional consumer-owned cache for values reused by the public manager facade.
 *
 * Only `getCurrentAccount` is required. Each other lookup is optional: one the cache omits runs its loader on every
 * call, uncached. A cache that keys entries by integration should key them by the descriptor's `id` and `domain`,
 * and treat `maybeConnected` and `sessionFingerprint` as the entry's etag, so a reconnect or a token change misses.
 *
 * The manager calls each method on the cache object itself, so a class instance (methods on its prototype) works.
 */
export interface IntegrationManagerCacheProvider {
	getCurrentAccount(
		integration: IntegrationAccountCacheDescriptor,
		cacheable: IntegrationManagerCacheLoader<Account>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<Account>;
	getRepositoryMetadata?(
		repo: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<RepositoryMetadata>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<RepositoryMetadata>;
	getRepositoryDefaultBranch?(
		repo: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<DefaultBranch>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<DefaultBranch>;
	getPullRequestForSha?(
		sha: string,
		repo: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<PullRequest>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<PullRequest>;
	getPullRequestForBranch?(
		branch: string,
		repo: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<PullRequest>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<PullRequest>;
	getPullRequest?(
		id: string,
		resource: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<PullRequest>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<PullRequest>;
	getIssueOrPullRequest?(
		id: string,
		type: IssueOrPullRequestType | undefined,
		resource: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<IssueOrPullRequest>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<IssueOrPullRequest>;
	getIssue?(
		id: string,
		resource: ResourceDescriptor,
		integration: IntegrationCacheDescriptor | undefined,
		cacheable: IntegrationManagerCacheLoader<Issue>,
		options?: IntegrationManagerCacheOptions,
	): IntegrationManagerCacheResult<Issue>;
	/** Evicts cached pull requests for the given installation origin, or all pull requests when omitted. */
	deletePullRequests?(scope?: { id: IntegrationCacheDescriptor['id']; domain: string }): void;
}

function loadUncached<T>(loader: IntegrationManagerCacheLoader<T>): IntegrationManagerCacheResult<T> {
	return loader(new CacheController()).value;
}

/**
 * What a consumer cache is handed in place of the integration itself. The getters read through to the integration
 * when the cache reads them, as reading the integration did, without handing a consumer the class.
 */
function toCacheDescriptor(integration: IntegrationCacheDescriptor): IntegrationCacheDescriptor;
function toCacheDescriptor(integration: IntegrationCacheDescriptor | undefined): IntegrationCacheDescriptor | undefined;
function toCacheDescriptor(
	integration: IntegrationCacheDescriptor | undefined,
): IntegrationCacheDescriptor | undefined {
	if (integration == null) return undefined;

	return {
		id: integration.id,
		domain: integration.domain,
		...(integration.installationOrigin != null && { installationOrigin: integration.installationOrigin }),
		get maybeConnected() {
			return integration.maybeConnected;
		},
		get sessionFingerprint() {
			return integration.sessionFingerprint;
		},
	};
}

const uncachedIntegrationCacheProvider: IntegrationCacheProvider = {
	getRepositoryMetadata: (_repo, _integration, loader) => loadUncached(loader),
	getRepositoryDefaultBranch: (_repo, _integration, loader) => loadUncached(loader),
	getPullRequestForSha: (_sha, _repo, _integration, loader) => loadUncached(loader),
	getPullRequestForBranch: (_branch, _repo, _integration, loader) => loadUncached(loader),
	getPullRequest: (_id, _resource, _integration, loader) => loadUncached(loader),
	getIssueOrPullRequest: (_id, _type, _resource, _integration, loader) => loadUncached(loader),
	getIssue: (_id, _resource, _integration, loader) => loadUncached(loader),
	getCurrentAccount: (_integration, loader) => loadUncached(loader),
	deletePullRequests: () => {},
};

/**
 * Adapts the consumer's cache to the internal one: each lookup the consumer supplies is called on `cache` itself (never
 * spread or detached, which would lose a class instance's prototype methods and `this`), and every other lookup runs
 * uncached.
 */
function toIntegrationCacheProvider(cache: IntegrationManagerCacheProvider | undefined): IntegrationCacheProvider {
	if (cache == null) return uncachedIntegrationCacheProvider;

	return {
		getRepositoryMetadata: (repo, integration, loader, options) =>
			cache.getRepositoryMetadata != null
				? cache.getRepositoryMetadata(repo, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getRepositoryDefaultBranch: (repo, integration, loader, options) =>
			cache.getRepositoryDefaultBranch != null
				? cache.getRepositoryDefaultBranch(repo, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getPullRequestForSha: (sha, repo, integration, loader, options) =>
			cache.getPullRequestForSha != null
				? cache.getPullRequestForSha(sha, repo, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getPullRequestForBranch: (branch, repo, integration, loader, options) =>
			cache.getPullRequestForBranch != null
				? cache.getPullRequestForBranch(branch, repo, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getPullRequest: (id, resource, integration, loader, options) =>
			cache.getPullRequest != null
				? cache.getPullRequest(id, resource, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getIssueOrPullRequest: (id, type, resource, integration, loader, options) =>
			cache.getIssueOrPullRequest != null
				? cache.getIssueOrPullRequest(id, type, resource, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getIssue: (id, resource, integration, loader, options) =>
			cache.getIssue != null
				? cache.getIssue(id, resource, toCacheDescriptor(integration), loader, options)
				: loadUncached(loader),
		getCurrentAccount: (integration, loader, options) =>
			cache.getCurrentAccount(toCacheDescriptor(integration), loader, options),
		deletePullRequests: scope => cache.deletePullRequests?.(scope),
	};
}

/**
 * Consumer-facing runtime for `createIntegrationManager`.
 *
 * External consumers may omit `cache`; reads then execute their loaders directly without cross-call caching.
 * The extension host's broader integration context remains private to the implementation.
 */
export interface IntegrationManagerContext {
	readonly storage: IntegrationStorageProvider;
	readonly account: AccountProvider;
	readonly config: ConfigProvider;
	readonly http: HttpProvider;
	readonly cache?: IntegrationManagerCacheProvider;
	readonly repositories: RepositoriesProvider;
	readonly hooks?: IntegrationServiceHooks;
}

export function toIntegrationServiceContext(ctx: IntegrationManagerContext): IntegrationServiceContext {
	return { ...ctx, cache: toIntegrationCacheProvider(ctx.cache) };
}
