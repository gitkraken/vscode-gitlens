import type { CollectionMetadata } from '@gitkraken/provider-apis';
import { JIRA_MAX_PROJECT_KEYS_PER_REQUEST } from '@gitkraken/provider-apis';
import type { Account } from '@gitlens/git/models/author.js';
import type { AutolinkReference } from '@gitlens/git/models/autolink.js';
import type { Issue, IssueProjection, IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type { IssueResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import type { Emitter } from '@gitlens/utils/event.js';
import { fnv1aHash64 } from '@gitlens/utils/hash.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { IntegrationAuthenticationService } from '../authentication/integrationAuthenticationService.js';
import type { ProviderAuthenticationSession } from '../authentication/models.js';
import { sessionExpiry, toTokenWithInfo } from '../authentication/models.js';
import { isIncompleteCollection, toCollectionScopeFailure } from '../collectionMetadata.js';
import { IssuesSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationServiceContext } from '../context.js';
import type { IntegrationConnectionChangeEvent } from '../integrationService.js';
import type {
	AccountWideIssuesResult,
	IssuesForProjectOptions,
	ProjectIssuesDrain,
	ProjectIssuesRequest,
	ProviderIssueSearchPage,
	SearchMyIssuesOptions,
} from '../models/issueReads.js';
import { groupProjectIssuesSearches, IssuesIntegration, toProjectsCollection } from '../models/issuesIntegration.js';
import type { IssueTrackerWriteConnection } from '../models/issueTrackerWrites.js';
import type { IntegrationKey } from '../models/publicIntegration.js';
import { areDomainsOnSameHost, baseUrlFromDomain } from '../utils/domain.utils.js';
import type { JiraIssueWriter } from './jiraIssueWrites.js';
import { providersMetadata } from './metadata.js';
import type { ProviderApiCollectionResult, ProviderRepoInput } from './models.js';
import { toAccount, toIssueShape, toProviderIssueStates } from './models.js';
import { isJiraServerMissingProjectError } from './providerErrors.js';
import type { ProvidersApi } from './providersApi.js';
import { DiscoveryCache, discoveryCacheTtl } from './utils/discoveryCache.js';
import { createIssueAutolinkReferences } from './utils/issueAutolinks.js';
import type { JiraDrainOptions, JiraIssuePageFetcher } from './utils/jiraIssueDrains.js';
import {
	drainJiraIssues,
	readUserScopedJiraIssues,
	searchJiraProjectIssues,
	summarizePageMetadata,
	toUniqueJiraIssueShapes,
	withFailureScope,
} from './utils/jiraIssueDrains.js';
import { searchJiraIssuesPage, selectJiraSearchResources, toJiraSearchSegments } from './utils/jiraIssueSearch.js';
import { mergeCollectionMetadata } from './utils/providerPaging.js';

const metadata = providersMetadata[IssuesSelfManagedHostIntegrationId.JiraServer];
const authProvider = Object.freeze({ id: metadata.id, scopes: metadata.scopes });
const maxPagesPerRequest = 10;

/**
 * Every clause is scoped by the HANDLE, and `options.userId` is deliberately ignored here — the one
 * place this provider diverges from Jira Cloud's, which applies it to `assignee`/`creator` (#5857).
 *
 * The two are not interchangeable because `Account.id` means something different per deployment. On
 * Cloud it is the `accountId`, which JQL resolves, so scoping by it fixes the deactivated-account case
 * where the display name no longer resolves. On Server it is the user KEY (`JIRAUSER10224`), which JQL
 * does not resolve at all: measured against a live Jira Server 8.20.13 site, `assignee in
 * ("JIRAUSER10224")` returns 0 with `"The value 'JIRAUSER10224' does not exist for the field
 * 'assignee'"` — the identical warning a genuinely nonexistent user produces — while the username and
 * the display name both return the real 4.
 *
 * So applying `userId` here would silently empty the read rather than harden it. Do not "fix" this
 * asymmetry to match Cloud without re-measuring against a Server instance.
 *
 * The handle itself is already the right one: `provider-apis` 0.60.0 maps `Account.username` from the
 * Server payload's `name` (falling back to `displayName` when absent), so these clauses are scoped by the
 * real username rather than a display name (GKDEV-3629). That is what makes the `mention` clause work at
 * all — it is a free-text `comment ~ "..."` over comment bodies, and a Jira mention is stored as
 * `[~username]`, which a display name never matches.
 */
function toUserIdentities(user: string): { userField: string; mention: string } {
	return { userField: user, mention: user };
}

/**
 * The single resource a Jira Server connection has: the instance itself.
 *
 * Jira Cloud's account spans many sites, so its resources come from an API call that lists them. A
 * self-hosted instance IS the one site the connection addresses, so there is nothing to enumerate — this
 * descriptor is synthesized from the configured host. Modelling it as a resource anyway keeps the
 * resource → project contract of {@link IssuesIntegration} intact, so every tracker read (`listOrgs`,
 * `listProjects`, `listIssueTrackerIssuesPage`) works unchanged.
 */
export interface JiraServerResourceDescriptor extends IssueResourceDescriptor {
	url: string;
}

export interface JiraServerProjectDescriptor extends IssueResourceDescriptor {
	resourceId: string;
}

export class JiraServerIntegration extends IssuesIntegration<IssuesSelfManagedHostIntegrationId.JiraServer> {
	readonly authProvider: IntegrationAuthenticationProviderDescriptor = authProvider;
	readonly id = IssuesSelfManagedHostIntegrationId.JiraServer;
	protected readonly key: IntegrationKey<IssuesSelfManagedHostIntegrationId.JiraServer>;
	readonly name: string = 'Jira Data Center';

	constructor(
		ctx: IntegrationServiceContext,
		authenticationService: IntegrationAuthenticationService,
		getProvidersApi: () => Promise<ProvidersApi>,
		didChangeConnection: Emitter<IntegrationConnectionChangeEvent>,
		private readonly _domain: string,
	) {
		super(ctx, authenticationService, getProvidersApi, didChangeConnection);
		this.key = `${this.id}:${this._domain}`;
	}

	get domain(): string {
		return this._domain;
	}

	protected override getSessionFingerprint(session: ProviderAuthenticationSession): string {
		return fnv1aHash64(JSON.stringify([this.apiBaseUrlFor(session), session.accessToken]));
	}

	async getIssueWriter(
		options: Extract<IssueTrackerWriteConnection, { providerId: IssuesSelfManagedHostIntegrationId.JiraServer }>,
		session: ProviderAuthenticationSession,
		isSelectionCurrent: () => boolean,
	): Promise<{ writer: JiraIssueWriter; isCurrent: () => boolean }> {
		const isSessionCurrent = this.authenticationService.trackStoredSession(this.id, session, true);
		const isCurrent = () =>
			isSelectionCurrent() &&
			this.isIntegrationAccessEnabled() &&
			!isSessionCurrent.isRetired() &&
			sessionExpiry(session.expiresAt) > Date.now();
		const api = await this.getProvidersApi();
		const writer = await api.getJiraServerIssueWriter(options, session, isCurrent, isSessionCurrent, () =>
			this.getIgnoreSSLErrors(),
		);
		return { writer: writer, isCurrent: isCurrent };
	}

	/**
	 * The URL every request for this connection is addressed to, built from the SESSION's domain rather than
	 * the integration's.
	 *
	 * `this.domain` is the host-keyed identity — `IntegrationService.get()` runs it through `hostFromDomain`
	 * so one host can't build two instances — which means it has had any context path stripped, and so has
	 * `session.domain`, which is stored as that same normalized host. Jira Data Center officially supports
	 * being mounted below a context path (`https://jira.example.com/jira`), so the address comes from
	 * {@link ProviderAuthenticationSession.baseUrl}, which carries the configured value verbatim; it falls
	 * back to the host when the backend reported nothing more, which is the common case.
	 *
	 * Takes the session rather than reading `_session` so a per-connection (multi-account) read is addressed
	 * to the host of the connection it resolved, not to whichever one happens to be current.
	 */
	protected apiBaseUrlFor(session: ProviderAuthenticationSession | undefined): string {
		const configured = baseUrlFromDomain(session?.baseUrl, session?.protocol);
		// A `baseUrl` from another host is not this connection's address — refuse it rather than routing this
		// integration's reads somewhere its key never named.
		if (configured != null && areDomainsOnSameHost(session?.baseUrl, this.domain)) return configured;

		return (
			baseUrlFromDomain(session?.domain, session?.protocol) ??
			baseUrlFromDomain(this.domain, session?.protocol) ??
			`${session?.protocol ?? 'https:'}//${this.domain}`
		);
	}

	/** The one resource this connection has — see {@link JiraServerResourceDescriptor}. */
	private resourceFor(session: ProviderAuthenticationSession | undefined): JiraServerResourceDescriptor {
		return { id: this.domain, key: this.domain, name: this.domain, url: this.apiBaseUrlFor(session) };
	}

	private readonly _autolinks = new Map<string, { autolinks: AutolinkReference[]; builtAt: number }>();
	private readonly _autolinksBuilds = new Map<string, Promise<AutolinkReference[]>>();

	override async autolinks(): Promise<AutolinkReference[]> {
		const generation = this.discoveryGeneration;
		const connected = this.maybeConnected ?? (await this.isConnected());
		if (!connected || this._session == null) return [];
		if (!this.isResolvedSessionCurrent(this._session, generation)) return [];

		const session = this._session;
		const cacheKey = this.projectsCacheKey(session);
		const cached = this._autolinks.get(cacheKey);
		if (this.connectionExpired === true) return cached?.autolinks ?? [];
		if (cached == null) return this.buildAutolinks(session);

		if (Date.now() - cached.builtAt >= discoveryCacheTtl) {
			void this.buildAutolinks(session);
		}
		return cached.autolinks;
	}

	private buildAutolinks(session: ProviderAuthenticationSession): Promise<AutolinkReference[]> {
		const cacheKey = this.projectsCacheKey(session);
		let build = this._autolinksBuilds.get(cacheKey);
		if (build == null) {
			build = this.buildAutolinksCore(session).finally(() => {
				if (this._autolinksBuilds.get(cacheKey) === build) {
					this._autolinksBuilds.delete(cacheKey);
				}
			});
			this._autolinksBuilds.set(cacheKey, build);
		}
		return build;
	}

	private async buildAutolinksCore(session: ProviderAuthenticationSession): Promise<AutolinkReference[]> {
		const cacheKey = this.projectsCacheKey(session);
		const generation = this._projects.generation;
		try {
			const resource = this.resourceFor(session);
			const result = await this.getProjectsForResourcesWithMetadataResult([resource]);
			if (this._projects.generation !== generation) return [];
			if (result?.value == null || result.error != null || isIncompleteCollection(result.value.metadata)) {
				return this._autolinks.get(cacheKey)?.autolinks ?? [];
			}

			const autolinks: AutolinkReference[] = [];
			for (const project of result.value.values) {
				if (project.key === project.id) continue;

				autolinks.push(
					...createIssueAutolinkReferences(
						project.key,
						`${resource.url}/browse/${project.key}-<num>`,
						resource,
					),
				);
			}
			this._autolinks.set(cacheKey, { autolinks: autolinks, builtAt: Date.now() });
			return autolinks;
		} catch (ex) {
			Logger.error(ex, 'JiraServerIntegration.autolinks');
			return this._autolinks.get(cacheKey)?.autolinks ?? [];
		}
	}

	protected override getProviderCurrentAccount(session: ProviderAuthenticationSession): Promise<Account | undefined> {
		return this.getProviderAccountForResource(session, this.resourceFor(session));
	}

	protected override async getProviderAccountForResource(
		session: ProviderAuthenticationSession,
		_resource: JiraServerResourceDescriptor,
	): Promise<Account | undefined> {
		const api = await this.getProvidersApi();
		const user = await api.getJiraServerCurrentUser(toTokenWithInfo(this.id, session), this.apiBaseUrlFor(session));

		if (user == null) return undefined;
		return toAccount(user, this);
	}

	protected override getProviderResourcesForUser(
		session: ProviderAuthenticationSession,
		_force?: boolean,
	): Promise<JiraServerResourceDescriptor[] | undefined> {
		// Synthesized from the configured host rather than fetched, so there is nothing to cache or force.
		return Promise.resolve([this.resourceFor(session)]);
	}

	/** Expires, and is dropped on a re-sync, so a project created or deleted mid-session is picked up (#5907). */
	private readonly _projects = new DiscoveryCache<JiraServerProjectDescriptor[]>();
	private readonly _projectReads = new Map<string, Promise<JiraServerProjectDescriptor[] | undefined>>();
	protected override getProviderProjectsForResources(
		session: ProviderAuthenticationSession,
		resources: JiraServerResourceDescriptor[],
	): Promise<JiraServerProjectDescriptor[] | undefined> {
		// Every resource here is this instance (see `getProviderResourcesForUser`), so one read serves them
		// all; a caller that passes none is asking for nothing.
		if (resources.length === 0) return Promise.resolve([]);

		const cacheKey = this.projectsCacheKey(session);
		const cached = this._projects.get(cacheKey);
		if (cached != null) return Promise.resolve(cached);

		let read = this._projectReads.get(cacheKey);
		if (read == null) {
			read = this.readProjectsCached(session, cacheKey).finally(() => {
				if (this._projectReads.get(cacheKey) === read) {
					this._projectReads.delete(cacheKey);
				}
			});
			this._projectReads.set(cacheKey, read);
		}
		return read;
	}

	private async readProjectsCached(
		session: ProviderAuthenticationSession,
		cacheKey: string,
	): Promise<JiraServerProjectDescriptor[] | undefined> {
		const generation = this._projects.generation;
		const descriptors = await this.readProjects(session);
		if (descriptors == null) return undefined;

		if (this._projects.set(cacheKey, descriptors, { generation: generation }) !== false) {
			this._autolinks.delete(cacheKey);
		}

		return descriptors;
	}

	protected override async getProviderUncachedProjectsForResourcesWithMetadata(
		session: ProviderAuthenticationSession,
		resources: JiraServerResourceDescriptor[],
	): Promise<ProviderApiCollectionResult<JiraServerProjectDescriptor>> {
		if (resources.length === 0) return { values: [] };

		return toProjectsCollection(await this.readProjects(session));
	}

	private async readProjects(
		session: ProviderAuthenticationSession,
	): Promise<JiraServerProjectDescriptor[] | undefined> {
		const api = await this.getProvidersApi();
		const projects = await api.getJiraServerProjects(
			toTokenWithInfo(this.id, session),
			this.apiBaseUrlFor(session),
		);
		if (projects == null) return undefined;
		if (projects.length === 0) {
			// Jira can serve anonymous empty projects after rejection without an identifying response header.
			const account = await this.getProviderAccountForResource(session, this.resourceFor(session));
			if ((account?.username ?? account?.name) == null) return undefined;
		}

		const resourceId = this.resourceFor(session).id;
		return projects.map<JiraServerProjectDescriptor>(p => ({
			id: p.id,
			// The project key, which selects the project (`listProjects`' `name`) and is what an issue key starts
			// with. The SDK does not validate it, so a missing or blank one falls back to the numeric id, never to the
			// display name, which can equal another project's key. The reads below still address the project by
			// `id`, which no other project can share.
			key: p.key?.trim() || p.id,
			name: p.name,
			resourceId: resourceId,
		}));
	}

	protected override async getProviderIssuesForProject(
		session: ProviderAuthenticationSession,
		project: JiraServerProjectDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<IssueShape[] | undefined> {
		return (await this.getProviderIssuesForProjectWithTruncation(session, project, options))?.values;
	}

	protected override async getProviderIssuesForProjectWithTruncation(
		session: ProviderAuthenticationSession,
		project: JiraServerProjectDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<ProjectIssuesDrain | undefined> {
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const api = await this.getProvidersApi();
		const baseUrl = this.apiBaseUrlFor(session);

		// The same drain as Jira Cloud's (`jiraIssueDrains.ts`): page to a defensive backstop, and report `truncated`
		// plus a structured failure rather than discarding an already-fetched prefix.
		const states = toProviderIssueStates(options?.state);
		// The numeric project id, not the name: JQL resolves `project = "<value>"` against key first, so a display
		// name that matches another project's key reads that project's issues instead. A Jira project key must begin
		// with a letter, so a purely numeric value can only be an id.
		const fetchPage: JiraIssuePageFetcher = (scope, cursor) =>
			api.getJiraServerIssuesForProjectPaged(tokenWithInfo, baseUrl, project.id, {
				...scope,
				cursor: cursor,
				states: states,
				sort: options?.sort,
			});
		const drainOptions: JiraDrainOptions = {
			maxPages: maxPagesPerRequest,
			// Scoped by key, as on Jira Cloud: the id addresses the read, the key is how a consumer names the project.
			failureScope: { providerId: this.id, resourceId: project.resourceId, projectId: project.key },
			providerName: 'Jira Server',
			// A project this connection can no longer see (deleted, or its browse permission removed) holds
			// no issues for it, and the project list that named it is stale: drop that list so the next read
			// re-reads it, instead of failing the whole provider on every read until a restart (#5907).
			isEmptyFailure: ex => {
				if (!isJiraServerMissingProjectError(ex)) return false;

				Logger.warn(`Jira Server project '${project.name}' (${project.id}) no longer exists or is not visible`);
				this.invalidateDiscoveryCaches();
				return true;
			},
		};

		if (options?.user != null) {
			const read = await readUserScopedJiraIssues(
				fetchPage,
				options.filters,
				toUserIdentities(options.user),
				drainOptions,
			);
			const values = toUniqueJiraIssueShapes(read.issues, this);
			const drain = { values: values, metadata: read.metadata, scope: drainOptions.failureScope };
			// `recovery: 'none'` for the whole set: the filter branches merge here, so even a pure backstop in one
			// branch is not fixable by narrowing this read's scope.
			return read.truncated ? { ...drain, truncated: true, recovery: 'none' } : { ...drain, truncated: false };
		}

		const unscoped = await drainJiraIssues(fetchPage, {}, drainOptions);
		const values = unscoped.issues
			.map(issue => toIssueShape(issue, this, { projection: 'project' }))
			.filter((result): result is IssueShape => result !== undefined);
		const drain = { values: values, metadata: unscoped.metadata, scope: drainOptions.failureScope };
		return unscoped.status !== 'complete'
			? { ...drain, truncated: true, recovery: unscoped.status === 'backstop' ? 'narrow-scope' : 'none' }
			: { ...drain, truncated: false };
	}

	/**
	 * Searches the instance's projects together for a user-scoped read, as Jira Cloud does per site: one JQL names
	 * up to {@link JIRA_MAX_PROJECT_KEYS_PER_REQUEST} projects of one user scope. An unscoped read stays per project,
	 * since its backstop is reported as `narrow-scope` per project.
	 */
	protected override getProjectIssuesSearches(
		requests: readonly ProjectIssuesRequest<JiraServerProjectDescriptor>[],
	): number[][] | undefined {
		return groupProjectIssuesSearches(
			requests,
			({ options }) =>
				options.user != null
					? [options.user, options.sort ?? '', options.state ?? '', options.filters?.join(',') ?? ''].join(
							'\0',
						)
					: undefined,
			JIRA_MAX_PROJECT_KEYS_PER_REQUEST,
		);
	}

	protected override async searchProviderProjectIssues(
		session: ProviderAuthenticationSession,
		requests: readonly ProjectIssuesRequest<JiraServerProjectDescriptor>[],
	): Promise<IssueShape[][] | undefined> {
		// Every request of a search shares its user scope (see `getProjectIssuesSearches`).
		const { options } = requests[0];
		if (options.user == null) return undefined;
		// One project's search is its own read, by the same numeric id, so it costs no more to read it as one. And it
		// reports what the search can't: a dropped issue's failure, which a search can only answer by being read again.
		if (requests.length === 1) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const api = await this.getProvidersApi();
		const baseUrl = this.apiBaseUrlFor(session);
		// By numeric id, as the per-project read names them (see there).
		const projectIds = requests.map(request => request.project.id);
		const states = toProviderIssueStates(options.state);

		return searchJiraProjectIssues(
			(userScope, cursor) =>
				api.getJiraServerIssuesForProjectsPaged(tokenWithInfo, baseUrl, projectIds, {
					...userScope,
					cursor: cursor,
					states: states,
					sort: options.sort,
				}),
			projectIds,
			options.filters,
			toUserIdentities(options.user),
			{ maxPages: maxPagesPerRequest, failureScope: { providerId: this.id }, providerName: 'Jira Server' },
			this,
		);
	}

	protected override async searchProviderIssuesPage(
		session: ProviderAuthenticationSession,
		options: {
			repos?: ProviderRepoInput[];
			org?: string;
			criteria?: IssueSearchCriteria;
			cursor?: string;
			pageSize?: number;
		},
	): Promise<ProviderIssueSearchPage | undefined> {
		const resource = this.resourceFor(session);
		const selected = selectJiraSearchResources(this.name, [resource], options);
		const projects = await this.getProviderProjectsForResources(session, selected);
		if (projects == null) return undefined;

		const segments = toJiraSearchSegments(projects, options.repos, project => project.id);
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const baseUrl = this.apiBaseUrlFor(session);
		return searchJiraIssuesPage(this, segments, {
			connectionId: session.id,
			accountId: session.account.id,
			criteria: options.criteria,
			cursor: options.cursor,
			pageSize: options.pageSize,
			// SEE: Data Center's `assignee in (...)` takes a username, not a user key (provider-apis `JiraProjectIssueOptions`).
			assignee: async () => {
				const account = await this.getProviderAccountForResource(session, resource);
				return account?.username ?? account?.name ?? undefined;
			},
			fetchPage: (segment, cursor, pageOptions) =>
				api.getJiraServerIssuesForProjectsPaged(tokenWithInfo, baseUrl, segment.projects, {
					...pageOptions,
					cursor: cursor,
				}),
		});
	}

	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		resources?: JiraServerResourceDescriptor[],
		cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		return (await this.searchProviderMyIssuesWithTruncation(session, resources, cancellation))?.values;
	}

	/**
	 * Account-wide "my issues" for this instance, drained to the backstop and reporting whether it got there.
	 *
	 * The override exists for the same reason the project drain reports `status`: the default
	 * implementation wraps whatever the normalized read returned as `truncated: false`, so a run that stopped
	 * at `maxPagesPerRequest` with pages left, or on a continuation the server never advanced, would be
	 * published as a complete account. Cancellation is NOT truncation — the caller asked for the stop and
	 * already knows the prefix is partial — so it breaks without setting the flag.
	 */
	protected override async searchProviderMyIssuesWithTruncation(
		session: ProviderAuthenticationSession,
		_resources?: JiraServerResourceDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyIssuesOptions,
	): Promise<AccountWideIssuesResult | undefined> {
		const api = await this.getProvidersApi();
		const states = toProviderIssueStates(options?.state);
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const baseUrl = this.apiBaseUrlFor(session);

		// Errors propagate, unlike Jira Cloud's sibling. Cloud swallows per resource because it loops over the
		// account's many sites and one bad site must not discard the others; this connection addresses exactly
		// one instance, so there is no sibling to protect and swallowing would turn every failure — an expired
		// token, an unreachable host — into an empty success. `searchMyIssuesWithTruncationResult` recovers the
		// throw into `{ error }`, which is what lets the caller warn instead of reporting "no issues".
		// Only the provider: the instance is this connection's single resource, so naming it would publish a
		// failure of the whole connection as one confined to a sub-scope (see `ProviderWarning.scope`).
		const accountScope = { providerId: this.id };
		const results: IssueShape[] = [];
		let cursor: string | undefined;
		let truncated = false;
		let metadata: CollectionMetadata | undefined;
		const pages: CollectionMetadata[] = [];

		const stopIncomplete = (reason: string) => {
			truncated = true;
			metadata = mergeCollectionMetadata(metadata, {
				completeness: 'partial',
				failures: [toCollectionScopeFailure(accountScope, new Error(reason))],
			});
		};

		for (let i = 0; i < maxPagesPerRequest; i++) {
			if (cancellation?.aborted) break;

			const page = await api.getJiraServerIssuesForCurrentUser(tokenWithInfo, baseUrl, {
				cursor: cursor,
				states: states,
			});
			if (page == null) {
				// Nothing fetched yet and no page is an empty account, not a failure; after a continuation it
				// means the server dropped the drain mid-way.
				if (cursor != null) {
					stopIncomplete('Jira Server returned no page after advertising a continuation');
				}
				break;
			}

			results.push(
				...page.data
					.map(issue => toIssueShape(issue, this, { projection: 'account' }))
					.filter((r): r is IssueShape => r != null),
			);
			// An issue the page dropped because it could not be read arrives here, not as a missing row; recorded under
			// the same scope as this read's other failures.
			if (page.metadata != null) {
				// Truncated too, as Jira Cloud's read is through `getPagedResult`: the account is missing that issue.
				truncated ||= isIncompleteCollection(page.metadata);
				pages.push(withFailureScope(page.metadata, accountScope));
			}

			if (!page.hasMore) break;

			// More pages are claimed but no advancing cursor came back: the drain can't continue, so flag it
			// rather than stopping silently.
			if (page.nextCursor == null || page.nextCursor === cursor) {
				stopIncomplete('Jira Server returned no advancing issue continuation');
				break;
			}

			cursor = page.nextCursor;
			// Pages remain but this was the last allowed iteration: the backstop stopped the drain.
			if (i === maxPagesPerRequest - 1) {
				stopIncomplete(
					`Jira Server account-wide issue drain stopped at the ${maxPagesPerRequest}-page backstop`,
				);
			}
		}

		return {
			values: results,
			truncated: truncated,
			metadata: mergeCollectionMetadata(summarizePageMetadata(pages), metadata),
		};
	}

	protected override async getProviderLinkedIssueOrPullRequest(
		session: ProviderAuthenticationSession,
		_resource: JiraServerResourceDescriptor,
		{ key }: { id: string; key: string },
	): Promise<IssueOrPullRequest | undefined> {
		const api = await this.getProvidersApi();
		const issue = await api.getJiraServerIssue(toTokenWithInfo(this.id, session), this.apiBaseUrlFor(session), key);
		return issue != null ? toIssueShape(issue, this, { projection: 'point' }) : undefined;
	}

	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		_resource: JiraServerResourceDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		return this.readIssue(session, id, 'point');
	}

	private async readIssue(
		session: ProviderAuthenticationSession,
		id: string,
		projection: IssueProjection,
	): Promise<Issue | undefined> {
		const api = await this.getProvidersApi();
		const apiResult = await api.getJiraServerIssue(
			toTokenWithInfo(this.id, session),
			this.apiBaseUrlFor(session),
			id,
		);
		const issue = apiResult != null ? toIssueShape(apiResult, this, { projection: projection }) : undefined;
		return issue != null ? { ...issue, type: 'issue' } : undefined;
	}

	/**
	 * The point read behind `getIssuesBatch`'s tracker targets (#5872). `resourceId` is this connection's single
	 * synthetic resource — the host itself, see {@link JiraServerResourceDescriptor} — so it selects nothing further
	 * here: the host was chosen upstream by `domain` (or the connection's configured domain) and the request is
	 * addressed to the SESSION's base URL like every other read. No `resourceUrl` is needed either, unlike Jira
	 * Cloud: its REST `self` link is an API endpoint, whereas `getJiraServerIssue` builds the browser link from
	 * the base URL it was addressed to. A key that names no issue resolves to `undefined`, a proven absence.
	 */
	protected override getProviderIssueByResourceId(
		session: ProviderAuthenticationSession,
		_resourceId: string,
		id: string,
		_resourceUrl: string | undefined,
	): Promise<Issue | undefined> {
		return this.readIssue(session, id, 'batch');
	}

	/**
	 * Caches are keyed by the ADDRESS the read was made against as well as the token: one integration instance
	 * exists per configured host and two hosts can hold the same token, so a token-only key would serve one
	 * host's projects for the other — and the host alone is not enough either, because a connection re-pointed
	 * to another context path on the same host keeps its token and would otherwise be served the old path's
	 * projects.
	 */
	private projectsCacheKey(session: ProviderAuthenticationSession): string {
		return `${this.apiBaseUrlFor(session)}:${session.accessToken}`;
	}

	protected override clearDiscoveryCaches(): void {
		this._projects.clear();
		this._projectReads.clear();
		this._autolinks.clear();
		this._autolinksBuilds.clear();
	}

	protected override providerOnDisconnect(): void {
		this.invalidateDiscoveryCaches();
	}
}
