import type { CollectionMetadata, CollectionScopeFailure, GitIssueState } from '@gitkraken/provider-apis';
import type { Account } from '@gitlens/git/models/author.js';
import type { AutolinkReference, DynamicAutolinkReference } from '@gitlens/git/models/autolink.js';
import type { Issue, IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type { IssueResourceDescriptor, ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { isIssueResourceDescriptor } from '@gitlens/git/utils/resourceDescriptor.utils.js';
import { chunk } from '@gitlens/utils/array.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import { Logger } from '@gitlens/utils/logger.js';
import { getScopedLogger } from '@gitlens/utils/logger.scoped.js';
import { mapSettledBounded } from '@gitlens/utils/promise.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type {
	ConfiguredIntegrationDescriptor,
	ConnectionResource,
	ProviderAuthenticationSession,
} from '../authentication/models.js';
import { toTokenWithInfo } from '../authentication/models.js';
import { toCollectionScopeFailure } from '../collectionMetadata.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { IntegrationReadUnavailableError, toError } from '../errors.js';
import { isReadSessionFailure } from '../models/integration.js';
import type {
	AccountWideIssuesResult,
	IssuesForProjectOptions,
	ProjectIssuesDrain,
	ProjectIssuesRequest,
	ProviderIssueSearchPage,
	SearchMyIssuesOptions,
} from '../models/issueReads.js';
import {
	groupProjectIssuesSearches,
	IssuesIntegration,
	splitProjectIssuesSearch,
} from '../models/issuesIntegration.js';
import type { IntegrationResult } from '../models/publicIntegration.js';
import { IssueFilter } from '../providerFilters.js';
import type { IssueEtagFields } from '../reads/etag.js';
import { resourceMatchesOrg } from '../reads/hierarchy.utils.js';
import type { LinearIssueEtagNode } from './linearIssuesEtag.js';
import { linearIssuesEtagMaxNumbers, toLinearIssueEtagFields } from './linearIssuesEtag.js';
import type { LinearIssueWriteConnection } from './linearIssueWriteTransport.js';
import { providersMetadata } from './metadata.js';
import type {
	ProviderApiCollectionResult,
	ProviderHierarchyResult,
	ProviderIssue,
	ProviderLinearProject,
	ProviderRepoInput,
} from './models.js';
import { fromProviderIssue, toIssueShape, toProviderIssueStates } from './models.js';
import { DiscoveryCache, isAutolinkSetExpired } from './utils/discoveryCache.js';
import { createIssueAutolinkReferences } from './utils/issueAutolinks.js';
import { linearIdentifier, searchLinearIssuesPage } from './utils/linearIssueSearch.js';
import {
	collectProviderPagedResult,
	mergeCollectionMetadata,
	providerFanOutConcurrency,
} from './utils/providerPaging.js';

const metadata = providersMetadata[IssuesCloudHostIntegrationId.Linear];
const authProvider = Object.freeze({ id: metadata.id, scopes: metadata.scopes });
const maxPagesPerRequest = 10;
/**
 * The account-wide drain's own backstop, separate from {@link maxPagesPerRequest}.
 *
 * Raised to 50 (5,000 issues at the SDK's 100-per-page) because 10 no longer means what it used to. That read
 * once fanned out over four overlapping relationship queries and merged them, so most of what a page cost was
 * rows already returned — a low budget capped the waste. It is now a single server-ordered query over an `or`
 * filter, so every page is 100 issues the caller has not seen, and the same budget just truncates real results
 * at 1,000.
 *
 * Reaching it is reported rather than silent: {@link LinearIntegration.searchProviderMyIssuesWithTruncation}
 * returns `truncated`, so the facade can say the read was incomplete instead of publishing a capped list as a
 * whole account. The bound stays — a runaway cursor must not spend requests forever — but it is now set where a
 * real Linear account is unlikely to reach it rather than where the duplication used to hurt.
 */
const maxAccountWidePagesPerRequest = 50;
const linearImplicitTeamsPageSize = 50;
/** The workspace Projects read's backstop: provider-apis pages them 100 at a time, so 2,000 Projects. */
const maxWorkspaceProjectPages = 20;
/** Long enough to span one tracker read, short enough that a profile change shows on the next. */
const recentAccountTTL = 60 * 1000;

export interface LinearTeamDescriptor extends IssueResourceDescriptor {
	avatarUrl: string | undefined;
}

export interface LinearOrganizationDescriptor extends IssueResourceDescriptor {
	url: string;
}

export interface LinearProjectDescriptor extends IssueResourceDescriptor {}

/** The part of a team read's filter that narrows it to the viewer. */
type LinearViewerScope = { assignees: string[]; githubSyncedCreators?: string[] };

/**
 * How a user-scoped team read narrows to the viewer: the issues assigned to them, plus, unless the caller asked for
 * assigned issues by name, the GitHub-synced issues they created. Linear's GitHub Issues sync makes the GitHub author
 * of an issue (one who linked their GitHub account) the creator of its Linear copy but assigns no one GitHub doesn't,
 * so an assignee-only read never returns the copy of a GitHub issue the user filed (gitkraken/kepler#4480). Only
 * synced issues widen, and only those the viewer created on either side: the rest of what the user created in Linear
 * stays out of "my issues", as does a synced issue they merely follow.
 */
function viewerScope(viewerId: string, filters: IssueFilter[] | undefined): LinearViewerScope {
	return filters?.includes(IssueFilter.Assignee)
		? { assignees: [viewerId] }
		: { assignees: [viewerId], githubSyncedCreators: [viewerId] };
}

export class LinearIntegration extends IssuesIntegration<IssuesCloudHostIntegrationId.Linear> {
	async getIssueWriteConnection(
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
	): Promise<LinearIssueWriteConnection | undefined> {
		if (!isSelectionCurrent()) return undefined;

		const { id, cloud } = connection;
		const session = await this.resolveReadSessionOrThrow(id, undefined, cloud);
		if (session?.id !== id || session.cloud !== cloud || !session.accessToken) return undefined;

		const tracked = this.trackWriteSession(session, { cloud: cloud, observeHostChanges: true });
		const isRetired = () => !isSelectionCurrent() || !this.isIntegrationAccessEnabled() || tracked.isRetired();
		return { session: session, isCurrent: tracked, isRetired: isRetired };
	}

	/**
	 * Built from the teams, so it follows them: rebuilt when the team list changes or the caches are dropped, and once
	 * {@link isAutolinkSetExpired}: older than the TTL, or than a shorter retry delay when the organization or the teams
	 * couldn't be read whole. An expired set is still served while it is rebuilt in the background, because autolinks
	 * are read on every render of a commit message and must not wait on the network (#5907, #6183).
	 */
	private readonly _autolinks = new Map<
		string,
		{
			autolinks: (AutolinkReference | DynamicAutolinkReference)[];
			builtAt: number;
			complete: boolean;
			isCurrent?: () => boolean;
		}
	>();
	private readonly _autolinksBuilds = new Map<string, Promise<(AutolinkReference | DynamicAutolinkReference)[]>>();
	private readonly _autolinksBuildLifetimes = new WeakMap<Promise<unknown>, () => boolean>();

	override async autolinks(): Promise<(AutolinkReference | DynamicAutolinkReference)[]> {
		const connected = this.maybeConnected ?? (await this.isConnected());
		if (!connected || this._session == null) {
			return [];
		}

		const session = this._session;
		const cached = this._autolinks.get(session.accessToken);
		if (!this.captureDiscoveryLifetime(session)() || cached?.isCurrent?.() === false) {
			this._autolinks.delete(session.accessToken);
			return [];
		}

		// A session kept through a failed refresh is expired: building with it would send that token to the provider
		// on every render, so serve whatever was built before (none after a forced re-sync) until a read refreshes it.
		if (this.connectionExpired === true) return cached?.autolinks ?? [];
		if (cached == null || (cached.builtAt === 0 && !cached.complete && cached.autolinks.length === 0)) {
			return this.buildAutolinks(session);
		}

		if (cached.builtAt === 0 || isAutolinkSetExpired(cached)) {
			void this.buildAutolinks(session);
		}
		return cached.autolinks;
	}

	/**
	 * One build per token at a time: concurrent renders share it rather than each re-reading the teams. A drop or a
	 * change to the team list retires it, so a render after one doesn't join a build reading the teams as they were
	 * before (#6170, #6184).
	 */
	private buildAutolinks(
		session: ProviderAuthenticationSession,
	): Promise<(AutolinkReference | DynamicAutolinkReference)[]> {
		const { accessToken } = session;
		let build = this._autolinksBuilds.get(accessToken);
		if (build == null || this._autolinksBuildLifetimes.get(build)?.() === false) {
			const isCurrent = this.captureDiscoveryLifetime(session);
			build = this.buildAutolinksCore(session, () => build).finally(() => {
				// A drop or a list change meanwhile retired this build, and the entry may be a later one's now.
				if (this._autolinksBuilds.get(accessToken) === build) {
					this._autolinksBuilds.delete(accessToken);
				}
			});
			this._autolinksBuilds.set(accessToken, build);
			this._autolinksBuildLifetimes.set(build, isCurrent);
		}
		return build;
	}

	private async buildAutolinksCore(
		session: ProviderAuthenticationSession,
		reader?: () => Promise<unknown> | undefined,
	): Promise<(AutolinkReference | DynamicAutolinkReference)[]> {
		const { accessToken } = session;
		const isCurrent = this.captureDiscoveryLifetime(session);
		const generation = this._teams.generation;
		try {
			const organization = await this.getOrganization(session, false, reader, isCurrent);
			if (organization != null && isCurrent() && this._teams.generation === generation) {
				const teams = await this.getTeamsWithMetadata(session, false, reader, isCurrent);
				if (teams != null && (!isCurrent() || this._teams.generation !== generation)) {
					// Existing waiters own this successful response, but the active generation must not retain it.
					return getTeamAutolinks(organization, teams.values);
				}
			}
		} catch (ex) {
			Logger.error(ex, 'LinearIntegration.autolinks');
		}
		return this.deriveAutolinks(accessToken, {
			isCurrent: isCurrent,
			store: isCurrent() && this._teams.generation === generation,
		});
	}

	private deriveAutolinks(
		accessToken: string,
		options?: {
			store?: boolean;
			settled?: boolean;
			isCurrent?: () => boolean;
		},
	): (AutolinkReference | DynamicAutolinkReference)[] {
		const organization = this._organizations.peek(accessToken);
		const complete = this._organizations.get(accessToken) != null && this._teams.get(accessToken) != null;
		const autolinks =
			organization != null ? getTeamAutolinks(organization, this._teams.peek(accessToken) ?? []) : [];
		for (const [token, cached] of this._autolinks) {
			if (cached.isCurrent?.() === false) {
				this._autolinks.delete(token);
			}
		}
		if (options?.store !== false) {
			this._autolinks.set(accessToken, {
				autolinks: autolinks,
				isCurrent: options?.isCurrent,
				complete: complete,
				// Stores preserve the retry deadline; only a settled build restarts it.
				builtAt:
					options?.settled !== false
						? Date.now()
						: this._autolinks.get(accessToken)?.builtAt || (complete ? Date.now() : 0),
			});
		}
		return autolinks;
	}

	private onDiscoveryStored(
		accessToken: string,
		reader: (() => Promise<unknown> | undefined) | undefined,
		isCurrent: () => boolean,
	): void {
		// A build's own store must not break sharing before its continuation runs.
		if (this._autolinksBuilds.get(accessToken) !== reader?.()) {
			this._autolinksBuilds.delete(accessToken);
		}
		this.deriveAutolinks(accessToken, { settled: false, isCurrent: isCurrent });
	}

	/** The workspace is the token's organization; kept only as a complete, trimmed pair. */
	override async getProviderResourceForSession(
		session: ProviderAuthenticationSession,
	): Promise<ConnectionResource | undefined> {
		const organization = await this.getOrganization(session, true);
		const id = organization?.id.trim();
		const name = organization?.name.trim();
		return id && name ? { id: id, name: name } : undefined;
	}

	private readonly _organizations = new DiscoveryCache<LinearOrganizationDescriptor>();
	/**
	 * In flight by token and discovery generation. The request can't be aborted (provider-apis takes no signal), so a
	 * lookup that outlives its caller's timeout is joined by the next one rather than piling another request on top of
	 * it; but not across a drop, since a lookup started before a forced refresh answers as from before it (#6162).
	 */
	private readonly _organizationRequests = new Map<string, Promise<LinearOrganizationDescriptor | undefined>>();
	private async getOrganization(
		session: ProviderAuthenticationSession,
		force: boolean = false,
		reader?: () => Promise<unknown> | undefined,
		isCurrent: () => boolean = this.captureDiscoveryLifetime(session),
	): Promise<LinearOrganizationDescriptor | undefined> {
		const { accessToken } = session;
		const cached = this._organizations.get(accessToken);
		if (cached != null && !force) return cached;

		const generation = this._organizations.generation;
		const started = this._organizations.startRead();
		const requestKey = `${this.discoveryGeneration}:${accessToken}`;
		let request = this._organizationRequests.get(requestKey);
		if (request == null) {
			request = this.fetchOrganization(session).finally(() => this._organizationRequests.delete(requestKey));
			this._organizationRequests.set(requestKey, request);
		}
		const organization = await request;
		if (organization == null) return undefined;

		const stored = this._organizations.set(accessToken, organization, {
			generation: generation,
			read: started,
			isCurrent: isCurrent,
		});
		if (stored === 'changed') {
			this.onDiscoveryStored(accessToken, reader, isCurrent);
		}
		return stored === false && isCurrent() && this._organizations.generation === generation
			? this._organizations.peek(accessToken)
			: organization;
	}

	private async fetchOrganization(
		session: ProviderAuthenticationSession,
	): Promise<LinearOrganizationDescriptor | undefined> {
		const api = await this.getProvidersApi();
		const organization = await api.getLinearOrganization(toTokenWithInfo(this.id, session));
		return (
			organization && {
				id: organization.id,
				key: organization.key,
				name: organization.name,
				url: organization.url,
			}
		);
	}

	/** Expires, and is dropped on a re-sync, so a team created or left mid-session is picked up (#5907). */
	private readonly _teams = new DiscoveryCache<LinearTeamDescriptor[]>();
	private async getTeams(
		session: ProviderAuthenticationSession,
		force: boolean = false,
	): Promise<LinearTeamDescriptor[] | undefined> {
		return (await this.getTeamsWithMetadata(session, force))?.values;
	}

	private async getTeamsWithMetadata(
		session: ProviderAuthenticationSession,
		force: boolean = false,
		reader?: () => Promise<unknown> | undefined,
		isCurrent: () => boolean = this.captureDiscoveryLifetime(session),
	): Promise<ProviderApiCollectionResult<LinearTeamDescriptor> | undefined> {
		const { accessToken } = session;

		const cachedResources = this._teams.get(accessToken);
		if (cachedResources != null && !force) return { values: cachedResources };

		const generation = this._teams.generation;
		const started = this._teams.startRead();
		const read = await this.readTeams(session);
		if (read == null) return read;

		// Not stored when the cache was dropped, or a read started after this one stored the teams, while this read
		// was in flight.
		const stored = this._teams.set(accessToken, read.values, {
			generation: generation,
			read: started,
			isCurrent: isCurrent,
			complete: read.metadata == null || read.metadata.completeness === 'complete',
		});
		if (stored === 'changed') {
			this.onDiscoveryStored(accessToken, reader, isCurrent);
		} else if (stored === false && isCurrent() && this._teams.generation === generation) {
			// Refused for a read started after it: answers with that read's newer list, which this older one must not
			// stand in for, not even once expired (#6184).
			return {
				values: this._teams.peek(accessToken) ?? read.values,
				metadata: this._teams.get(accessToken) == null ? { completeness: 'unknown' } : undefined,
			};
		}
		return read;
	}

	private async readTeams(
		session: ProviderAuthenticationSession,
	): Promise<ProviderApiCollectionResult<LinearTeamDescriptor> | undefined> {
		const api = await this.getProvidersApi();
		const teams = await api.getLinearTeamsForCurrentUser(toTokenWithInfo(this.id, session));
		// The key prefixes every issue identifier (`ENG-123`), so a team without one (Linear always sends one) could be
		// neither split into nor autolinked.
		const descriptors: LinearTeamDescriptor[] | undefined = teams?.flatMap(t =>
			t.key != null ? [{ id: t.id, key: t.key, name: t.name, avatarUrl: t.icon ?? undefined }] : [],
		);
		if (descriptors == null) return undefined;

		// provider-apis currently requests Linear's teams connection without pageInfo or a cursor. Linear's
		// implicit page size is 50, so exactly a full page cannot prove there is no team 51. Preserve the useful
		// prefix, but mark it unknown so the next discovery read retries instead of treating it as
		// authoritative. Once provider-apis exposes a paged primitive, replace this fail-closed guard with a drain.
		if (descriptors.length >= linearImplicitTeamsPageSize) {
			return { values: descriptors, metadata: { completeness: 'unknown' } };
		}

		return { values: descriptors };
	}

	/**
	 * The workspace's Linear Projects (Linear's `Project` entity), drained across their pages. Separate from the
	 * teams this integration lists as its projects: a Linear Project can span several teams, and selecting one
	 * narrows an issue read (`IssuesForProjectOptions.linearProjects`) rather than naming what is read.
	 *
	 * Cached like the teams, and only when complete: a drain cut short by its backstop or a failed page is returned
	 * with its `truncated`/`metadata` so the facade can say so, and read again next time. A first-page failure
	 * rejects, which the result wrapper turns into `{ error }`. `fresh` reads past the cache and any read in flight,
	 * for a caller that must not take a list from before what it needs to see (a Project created since).
	 */
	@trace()
	async getWorkspaceProjectsResult(
		connectionId?: string,
		options?: { fresh?: boolean },
	): Promise<IntegrationResult<ProviderHierarchyResult<ProviderLinearProject>>> {
		const scope = getScopedLogger();
		// `connectionId` targets a specific account (multi-account); omitted reads the primary.
		const session = await this.resolveReadSession(connectionId, scope);
		if (session == null || isReadSessionFailure(session)) return session && { error: session.error };

		try {
			const projects = await this.getWorkspaceProjects(session, options?.fresh === true);
			await this.confirmScopedAuthFailures(session, projects.metadata);
			this.resetRequestExceptionCount('getProjectsForResources', connectionId);
			return { value: projects };
		} catch (ex) {
			this.handleProviderException('getProjectsForResources', ex, { connectionId: connectionId });
			return { error: toError(ex) };
		}
	}

	/** Expires, and is dropped on a re-sync, so a Project created or archived mid-session is picked up. */
	private readonly _workspaceProjects = new DiscoveryCache<ProviderLinearProject[]>();
	/**
	 * In flight by token, with the cache generation it started under: concurrent cold reads share one drain, but a
	 * read after the cache was dropped (a `forceSync`) never joins one started before, which could miss what it asks
	 * to see.
	 */
	private readonly _workspaceProjectsReads = new Map<
		string,
		{ generation: number; isCurrent: () => boolean; read: Promise<ProviderHierarchyResult<ProviderLinearProject>> }
	>();
	private getWorkspaceProjects(
		session: ProviderAuthenticationSession,
		fresh: boolean,
	): Promise<ProviderHierarchyResult<ProviderLinearProject>> {
		const { accessToken } = session;
		const generation = this._workspaceProjects.generation;
		const isCurrent = this.captureDiscoveryLifetime(session);
		if (!fresh) {
			const cached = this._workspaceProjects.get(accessToken);
			if (cached != null) return Promise.resolve({ values: cached });

			const inFlight = this._workspaceProjectsReads.get(accessToken);
			if (inFlight?.generation === generation && inFlight.isCurrent()) return inFlight.read;
		}

		const entry = { generation: generation, isCurrent: isCurrent, read: this.readWorkspaceProjects(session) };
		entry.read = entry.read.then(result => {
			if (
				this._workspaceProjectsReads.get(accessToken) === entry &&
				result.truncated !== true &&
				(result.metadata == null || result.metadata.completeness === 'complete')
			) {
				this._workspaceProjects.set(accessToken, result.values, {
					generation: generation,
					isCurrent: isCurrent,
				});
			}
			return result;
		});
		this._workspaceProjectsReads.set(accessToken, entry);
		void entry.read
			.finally(() => {
				if (this._workspaceProjectsReads.get(accessToken) === entry) {
					this._workspaceProjectsReads.delete(accessToken);
				}
			})
			.catch(() => {});
		return entry.read;
	}

	/**
	 * Drains the Projects cursor up to {@link maxWorkspaceProjectPages}. A first-page failure rejects, so the read
	 * fails as the team read does rather than reading as a workspace with no Projects; a later one keeps the prefix
	 * and records the failure, as do a stalled cursor and the backstop with pages left.
	 */
	private async readWorkspaceProjects(
		session: ProviderAuthenticationSession,
	): Promise<ProviderHierarchyResult<ProviderLinearProject>> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		let pagesRead = 0;
		let firstPageError: Error | undefined;
		const read = await collectProviderPagedResult(
			async cursor => {
				try {
					const page = await api.getLinearProjects(tokenWithInfo, { cursor: cursor });
					pagesRead++;
					return page;
				} catch (ex) {
					if (pagesRead === 0) {
						firstPageError = toError(ex);
					}
					throw ex;
				}
			},
			maxWorkspaceProjectPages,
			{ providerId: this.id },
		);
		// The drain records any failure against its scope and keeps the prefix; with no prefix, there is no list.
		if (firstPageError != null) throw firstPageError;

		return read;
	}

	protected override async getProviderResourcesForUser(
		session: ProviderAuthenticationSession,
	): Promise<ResourceDescriptor[] | undefined> {
		const organization = await this.getOrganization(session);
		return organization != null ? [organization] : undefined;
	}
	protected override async getProviderUncachedResourcesForUser(
		session: ProviderAuthenticationSession,
	): Promise<ResourceDescriptor[] | undefined> {
		// Joins none in flight, unlike `getOrganization`: one may have started before what the caller needs to see.
		const organization = await this.fetchOrganization(session);
		return organization != null ? [organization] : undefined;
	}
	protected override getProviderProjectsForResources(
		session: ProviderAuthenticationSession,
		_resources: ResourceDescriptor[],
	): Promise<ResourceDescriptor[] | undefined> {
		return this.getTeams(session);
	}
	protected override async getProviderProjectsForResourcesWithMetadata(
		session: ProviderAuthenticationSession,
		_resources: ResourceDescriptor[],
	): Promise<ProviderApiCollectionResult<ResourceDescriptor>> {
		return (await this.getTeamsWithMetadata(session)) ?? { values: [], metadata: { completeness: 'unknown' } };
	}
	protected override async getProviderUncachedProjectsForResourcesWithMetadata(
		session: ProviderAuthenticationSession,
		_resources: ResourceDescriptor[],
	): Promise<ProviderApiCollectionResult<ResourceDescriptor>> {
		return (await this.readTeams(session)) ?? { values: [], metadata: { completeness: 'unknown' } };
	}

	protected override clearDiscoveryCaches(): void {
		this._organizations.clear();
		this._teams.clear();
		this._workspaceProjects.clear();
		this._workspaceProjectsReads.clear();
		this._autolinks.clear();
		this._autolinksBuilds.clear();
		this._recentAccounts.clear();
	}
	readonly authProvider: IntegrationAuthenticationProviderDescriptor = authProvider;

	/**
	 * Always asks Linear: the host's current-account cache decides when this runs. The viewer query is account-wide,
	 * so the answer is lent briefly to the per-resource lookup a tracker read makes right after it.
	 */
	protected override async getProviderCurrentAccount(
		session: ProviderAuthenticationSession,
	): Promise<Account | undefined> {
		const account = await this.fetchAccount(session);
		if (account != null) {
			this._recentAccounts.set(session.accessToken, Promise.resolve(account));
		}
		return account;
	}

	protected override getProviderUncachedAccountForResource(
		session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
	): Promise<Account | undefined> {
		return this.fetchAccount(session);
	}

	protected override async getProviderAccountForResource(
		session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
	): Promise<Account | undefined> {
		return this._recentAccounts.getOrCreate(session.accessToken, () => this.fetchAccount(session), {
			evictWhen: account => account == null,
		});
	}

	private readonly _recentAccounts = new PromiseCache<string, Account | undefined>({
		capacity: 10,
		createTTL: recentAccountTTL,
	});

	private async fetchAccount(session: ProviderAuthenticationSession): Promise<Account | undefined> {
		const api = await this.getProvidersApi();
		// The SDK fills `username` with the viewer's displayName, the handle it also reports as every issue
		// author's and assignee's username.
		const user = await api.getLinearCurrentUser(toTokenWithInfo(this.id, session));
		if (user == null) return undefined;

		return {
			provider: this,
			id: user.id,
			name: user.name ?? user.username ?? undefined,
			username: user.username ?? undefined,
			email: user.email ?? undefined,
			avatarUrl: user.avatarUrl ?? undefined,
		};
	}

	protected override async getProviderIssuesForProject(
		session: ProviderAuthenticationSession,
		project: ResourceDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<IssueShape[] | undefined> {
		return (await this.getProviderIssuesForProjectWithTruncation(session, project, options))?.values;
	}

	protected override async getProviderIssuesForProjectWithTruncation(
		session: ProviderAuthenticationSession,
		project: ResourceDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<ProjectIssuesDrain | undefined> {
		if (!isIssueResourceDescriptor(project)) return undefined;

		// Scope to "my issues" by the viewer's stable id, not the passed display name: Linear's `name` (full name)
		// and `displayName` (nickname) are distinct fields, and assignees are normalized with `.name` = the full
		// name while the caller's `user` is the displayName — so a name string can miss. The assignee `.id` is the
		// Linear user id, which is unambiguous.
		let viewerId: string | undefined;
		if (options?.user != null) {
			viewerId = await this.getViewerId(session, options);
			// If the viewer can't be resolved we can't scope to "my issues" — returning the unfiltered team
			// issues would leak everyone else's, and returning [] is indistinguishable from "no issues assigned
			// to me". Throw so the facade (getIssuesForProjectResult → runCaptured) surfaces a warning +
			// fetchFailed the caller can act on, instead of a silent empty.
			if (viewerId == null) {
				throw new IntegrationReadUnavailableError(
					metadata.name,
					'could not resolve the current user to scope issues to',
				);
			}
		}

		// `getProviderProjectsForResources` returns Linear teams, so `project.id` is a team id here.
		//
		// The state and the viewer are narrowed server-side, not after the drain: a team's done work and other
		// people's issues would otherwise count against the backstop, so a busy team runs out of pages before the
		// viewer's open issues and hands back a page that looks complete.
		const drain = await this.drainIssues(
			session,
			{
				teams: [project.id],
				...(options?.linearProjects?.length ? { projects: [...options.linearProjects] } : {}),
				...(viewerId != null ? viewerScope(viewerId, options?.filters) : {}),
				states: toProviderIssueStates(options?.state),
			},
			options?.sort,
			{ providerId: this.id, projectId: project.id },
		);

		return drain.truncated
			? { values: drain.issues, truncated: true, recovery: 'none', metadata: drain.metadata }
			: { values: drain.issues, truncated: false, metadata: drain.metadata };
	}

	/**
	 * Searches every team of a user-scoped read together: one `getIssues` names all of them and the viewer's scope
	 * (see {@link viewerScope}), so a team with none of the user's issues costs no request of its own. Linear's filter
	 * is a GraphQL body, not a query string, so there is no key bound to chunk at.
	 *
	 * A read narrowed to Linear Projects is searched together even across every assignee: the Projects already bound
	 * it to a few teams' worth of issues, so a team holding none of them costs no request either. An unnarrowed read
	 * of every assignee is still read team by team, since a search over all of them would just spend one team's page
	 * budget before falling back.
	 */
	protected override getProjectIssuesSearches(
		requests: readonly ProjectIssuesRequest<ResourceDescriptor>[],
	): number[][] | undefined {
		return groupProjectIssuesSearches(requests, ({ project, options }) =>
			(options.user != null || options.linearProjects?.length) && isIssueResourceDescriptor(project)
				? [
						options.user ?? '',
						options.userId ?? '',
						options.sort ?? '',
						options.state ?? '',
						options.filters?.join(',') ?? '',
						...(options.linearProjects ?? []),
					].join('\0')
				: undefined,
		);
	}

	protected override async searchProviderProjectIssues(
		session: ProviderAuthenticationSession,
		requests: readonly ProjectIssuesRequest<ResourceDescriptor>[],
	): Promise<IssueShape[][] | undefined> {
		// Every request of a search shares every option read here (see the key in `getProjectIssuesSearches`).
		const { options } = requests[0];
		let viewerId: string | undefined;
		if (options.user != null) {
			// Unresolvable here means each team's own read throws the same warning, so let them.
			viewerId = await this.getViewerId(session, options);
			if (viewerId == null) return undefined;
		} else if (!options.linearProjects?.length) {
			return undefined;
		}

		const teams = requests.map(request => request.project).filter(isIssueResourceDescriptor);
		if (teams.length !== requests.length) return undefined;

		const drain = await this.drainIssues(
			session,
			{
				teams: teams.map(team => team.id),
				...(options.linearProjects?.length ? { projects: [...options.linearProjects] } : {}),
				...(viewerId != null ? viewerScope(viewerId, options.filters) : {}),
				states: toProviderIssueStates(options.state),
			},
			options.sort,
			// Never published: an incomplete search is read again per team, which records its own failures.
			{ providerId: this.id },
		);
		// Deliberately discarded rather than served: an incomplete search says nothing about which of its teams it
		// covered, so only the per-team reads can report each one's completeness. The waste is bounded by one team's
		// page budget, and paid only by a search that needed more than that or failed partway.
		if (drain.truncated || (drain.metadata != null && drain.metadata.completeness !== 'complete')) {
			return undefined;
		}

		// A normalized Linear issue carries its team only inside `project`, which is absent for an issue in no
		// Linear project, so split by the identifier instead: Linear numbers every issue `<team key>-<n>`, and
		// renumbers it under its new team's key when it moves.
		return splitProjectIssuesSearch(
			teams.map(team => team.key),
			drain.issues,
			issue => {
				const separator = issue.id.lastIndexOf('-');
				return separator > 0 ? issue.id.slice(0, separator) : undefined;
			},
		);
	}

	protected override async searchProviderIssuesPage(
		session: ProviderAuthenticationSession,
		options: {
			repos?: ProviderRepoInput[];
			org?: string;
			criteria?: IssueSearchCriteria;
			cursor?: string;
			linearProjects?: string[];
		},
	): Promise<ProviderIssueSearchPage | undefined> {
		const organization = await this.getOrganization(session);
		if (organization == null) return undefined;

		const isWorkspace = (value: string) => resourceMatchesOrg(organization, value);
		const inScope = !options.org || isWorkspace(options.org);
		const teams = inScope ? await this.getTeamsWithMetadata(session) : undefined;
		const names = options.repos?.filter(repo => isWorkspace(repo.namespace)).map(repo => repo.name);
		// KEEP: id, then key, then name, so a team named like another team's key or id never widens the search.
		const matched = new Set(
			names?.map(
				name =>
					teams?.values.find(team => team.id === name) ??
					teams?.values.find(team => team.key === name) ??
					teams?.values.find(team => team.name === name),
			),
		);
		const selected = (teams?.values ?? []).filter(team => (options.repos?.length ? matched.has(team) : true));

		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		return searchLinearIssuesPage(this, {
			connectionId: session.id,
			accountId: session.account.id,
			organizationUrl: organization.url,
			teams: selected,
			linearProjects: options.linearProjects,
			criteria: options.criteria,
			cursor: options.cursor,
			metadata: teams?.metadata,
			viewerId: () => this.getViewerId(session, {}),
			getIssue: identifier => this.getVisibleProviderIssue(session, organization.id, identifier),
			fetchPage: (filter, cursor, sort) =>
				api.getLinearIssues(tokenWithInfo, filter, { cursor: cursor, sort: sort }),
		});
	}

	private readonly _viewerIds = new PromiseCache<string, string | undefined>({ capacity: 10 });
	/**
	 * The viewer's Linear user id: the caller's resolved `userId` when it has one, else the viewer query, shared per
	 * token. A tracker read hands each team the id of the team's own resource, which Linear's team descriptors don't
	 * name, so without sharing every team read (and a search's fallback) would ask for the viewer again.
	 */
	private getViewerId(
		session: ProviderAuthenticationSession,
		options: IssuesForProjectOptions,
	): Promise<string | undefined> {
		if (options.userId) return Promise.resolve(options.userId);

		return this._viewerIds.getOrCreate(
			session.accessToken,
			async () => {
				const api = await this.getProvidersApi();
				return (await api.getLinearCurrentUser(toTokenWithInfo(this.id, session)))?.id;
			},
			// Only a resolved id is worth keeping; an unresolved viewer is asked for again next time, as is a failure.
			{ evictWhen: id => id == null },
		);
	}

	/**
	 * Follows `getIssues`' cursor up to {@link maxPagesPerRequest}. `truncated` is set when that backstop stopped
	 * the drain with more pages still available, when the provider stalled its cursor or flagged its paging as
	 * truncated, or when a page after the first failed, which is recorded at `failureScope` while the prefix is
	 * kept. A failure before any issue was kept throws, so the caller sees a hard error rather than an empty success.
	 */
	private async drainIssues(
		session: ProviderAuthenticationSession,
		filter: { teams: string[]; projects?: string[]; states?: GitIssueState[] } & Partial<LinearViewerScope>,
		sort: IssuesForProjectOptions['sort'],
		failureScope: CollectionScopeFailure['scope'],
	): Promise<{ issues: IssueShape[]; truncated: boolean; metadata?: CollectionMetadata }> {
		const api = await this.getProvidersApi();
		const assignees = filter.assignees?.length ? filter.assignees : undefined;
		const syncedCreators = filter.githubSyncedCreators?.length ? filter.githubSyncedCreators : undefined;
		let cursor: string | undefined;
		let hasMore: boolean;
		let requestCount = 0;
		let truncated = false;
		let collectionMetadata: CollectionMetadata | undefined;
		const issues: IssueShape[] = [];
		do {
			let result: Awaited<ReturnType<typeof api.getLinearIssues>>;
			try {
				result = await api.getLinearIssues(toTokenWithInfo(this.id, session), filter, {
					cursor: cursor,
					sort: sort,
				});
			} catch (ex) {
				// Keyed on what was kept, not on the page: provider-apis can empty a page it filters after the query
				// (synced-creator reads) and still report more, and a drain that kept nothing has nothing to serve, so
				// its caller retries it rather than recording an empty prefix as read.
				if (issues.length === 0) throw ex;

				truncated = true;
				collectionMetadata = mergeCollectionMetadata(collectionMetadata, {
					completeness: 'partial',
					failures: [toCollectionScopeFailure(failureScope, ex)],
				});
				break;
			}
			requestCount += 1;
			hasMore = result.paging?.more ?? false;
			const nextCursor = result.paging?.cursor;
			truncated ||= result.paging?.truncated === true;
			collectionMetadata = mergeCollectionMetadata(collectionMetadata, result.metadata);
			for (const issue of result.values) {
				const shape = toIssueShape(issue, this, { projection: 'project' });
				// The read already scopes to the assignees and to the synced issues the creators filed, leaving out the
				// issues with no GitHub sync link (`[]`) and keeping one whose link list Linear failed to resolve
				// (absent). Checking again keeps another user's issue, or an unsynced one only its GitHub attachment
				// matched, out of "my issues" should the provider ever return one.
				if (
					shape != null &&
					(assignees == null ||
						shape.assignees?.some(a => assignees.includes(a.id)) ||
						(syncedCreators != null &&
							shape.author != null &&
							syncedCreators.includes(shape.author.id) &&
							shape.syncedWith?.length !== 0))
				) {
					issues.push(shape);
				}
			}
			// The provider claims more but returns no advancing cursor: we can't continue without re-reading the
			// same page, so the drain is incomplete — flag it rather than silently stopping.
			if (hasMore && (nextCursor == null || nextCursor === cursor)) {
				truncated = true;
				break;
			}

			cursor = nextCursor;
			if (hasMore && requestCount >= maxPagesPerRequest) {
				truncated = true;
			}
		} while (requestCount < maxPagesPerRequest && hasMore);

		return { issues: issues, truncated: truncated, metadata: collectionMetadata };
	}

	override get id(): IssuesCloudHostIntegrationId.Linear {
		return IssuesCloudHostIntegrationId.Linear;
	}
	protected override get key(): 'linear' {
		return 'linear';
	}
	override get name(): string {
		return metadata.name;
	}
	override get domain(): string {
		return metadata.domain;
	}
	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		resources?: ResourceDescriptor[],
		cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		return (await this.searchProviderMyIssuesWithTruncation(session, resources, cancellation))?.values;
	}

	/**
	 * Account-wide "my issues" for Linear, drained to exhaustion and reporting whether it got there.
	 *
	 * The SDK read is one server-ordered query over an `or` filter across the four relationships (assigned,
	 * created, named in an issue's content, named in a comment), so each page is 100 issues the caller has not
	 * seen and the pages are ordered as one sequence. Draining it is therefore just following the cursor.
	 *
	 * Overridden rather than left to the base default because that default hardcodes `truncated: false`, and a
	 * bounded drain that stops early is exactly the case a caller must be able to see. Three things end the
	 * drain, and only one of them is completion:
	 *
	 * - the provider says there is no next page — complete;
	 * - the backstop is reached — `truncated`, because issues beyond it exist and were not read;
	 * - the provider claims a next page but hands back a cursor that does not advance — also `truncated`, since
	 *   the read cannot continue and the remainder is unreachable rather than absent.
	 *
	 * Cancellation is deliberately NOT truncation: the caller asked for the read to stop, so the partial list is
	 * what it asked for, and flagging it would surface an incompleteness warning for a user action.
	 */
	protected override async searchProviderMyIssuesWithTruncation(
		session: ProviderAuthenticationSession,
		resources?: ResourceDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyIssuesOptions,
	): Promise<AccountWideIssuesResult | undefined> {
		if (resources != null) {
			return undefined;
		}

		const api = await this.getProvidersApi();
		const states = toProviderIssueStates(options?.state);
		let cursor = undefined;
		// Starts false so an immediate cancellation, which leaves the loop before the first response, reads as
		// "no more pages known" rather than as an unfinished drain.
		let hasMore = false;
		let requestCount = 0;
		let truncated = false;
		const issues = [];
		try {
			do {
				if (cancellation?.aborted) {
					break;
				}

				const result = await api.getIssuesForCurrentUser(toTokenWithInfo(this.id, session), {
					cursor: cursor,
					states: states,
					sort: options?.sort,
				});
				requestCount += 1;
				hasMore = result.paging?.more ?? false;
				const nextCursor = result.paging?.cursor;

				// Keep this page before deciding whether to continue: the request is already paid for, so
				// dropping its rows would lose real results to save nothing.
				const formattedIssues = result.values
					.map(issue => toIssueShape(issue, this, { projection: 'account' }))
					.filter((result): result is IssueShape => result != null);
				if (formattedIssues.length > 0) {
					issues.push(...formattedIssues);
				}

				// The provider claims more but hands back no advancing cursor: continuing would re-read the page
				// just returned. `ProvidersApi.getPagedResult` already normalizes this into `more: false`, so
				// this is a backstop for if that ever stops holding rather than a case seen today -- but the rest
				// of the account is unreachable either way, which is what `truncated` says.
				if (hasMore && (nextCursor == null || nextCursor === cursor)) {
					truncated = true;
					break;
				}

				cursor = nextCursor;
			} while (requestCount < maxAccountWidePagesPerRequest && hasMore);

			// Ran out of budget with pages still to come.
			if (hasMore && requestCount >= maxAccountWidePagesPerRequest) {
				truncated = true;
			}
		} catch (ex) {
			if (issues.length === 0) {
				throw ex;
			}

			// Kept what was already fetched, so the list is real but short of the account.
			truncated = true;
			Logger.error(ex, 'searchProviderMyIssues');
		}
		return { values: issues, truncated: truncated };
	}
	protected override async getProviderLinkedIssueOrPullRequest(
		session: ProviderAuthenticationSession,
		resource: ResourceDescriptor,
		{ key }: { id: string; key: string },
		_type: undefined | IssueOrPullRequestType,
	): Promise<IssueOrPullRequest | undefined> {
		const issue = await this.getRawProviderIssue(session, resource, key);
		const autolinkableIssue: ProviderIssue | undefined = issue && {
			...issue,
			url: this.getIssueAutolinkLikeUrl(issue),
		};
		return autolinkableIssue && toIssueShape(autolinkableIssue, this, { projection: 'point' });
	}
	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		resource: ResourceDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		const result = await this.getRawProviderIssue(session, resource, id);
		return result && fromProviderIssue(result, this, { projection: 'point' });
	}

	protected override async getProviderIssueByResourceId(
		session: ProviderAuthenticationSession,
		resourceId: string,
		id: string,
		_resourceUrl: string | undefined,
	): Promise<Issue | undefined> {
		const result = await this.getVisibleProviderIssue(session, resourceId, id);
		return result && fromProviderIssue(result, this, { projection: 'batch' });
	}

	/**
	 * The cheap check behind the batch issue read's etags: one `issues` query per team and
	 * {@link linearIssuesEtagMaxNumbers} distinct numbers, where {@link getProviderIssueByResourceId} sends one request
	 * per issue. A request that throws rejects only its own targets' slots, with its error classified as the full
	 * read's would be.
	 *
	 * An explicitly trashed issue proves absence. A missing row cannot prove it because Linear's full point read can
	 * resolve an old identifier after a team rename or move.
	 */
	protected override async getProviderIssuesEtagFieldsByResourceId(
		session: ProviderAuthenticationSession,
		targets: readonly { resourceId: string; identifier: string; resourceUrl?: string }[],
	): Promise<PromiseSettledResult<IssueEtagFields | undefined>[] | undefined> {
		const slots = new Array<PromiseSettledResult<IssueEtagFields | undefined>>(targets.length);
		let answered = false;
		let failed = false;

		// Each workspace and team's distinct numbers, with the targets asking for each.
		const byTeam = new Map<string, { teamKey: string; numbers: Map<number, number[]> }>();
		for (const [index, target] of targets.entries()) {
			const match = linearIdentifier.exec(target.identifier);
			const number = match != null ? Number(match[2]) : Number.NaN;
			// Only a number written as Linear writes it, so `ENG-012` never answers for `ENG-12`.
			if (match == null || !Number.isSafeInteger(number) || String(number) !== match[2]) {
				slots[index] = {
					status: 'rejected',
					reason: new Error(`Not a Linear issue identifier: ${target.identifier}`),
				};
				continue;
			}

			const teamKey = match[1].toUpperCase();
			const groupKey = `${target.resourceId}\n${teamKey}`;
			let group = byTeam.get(groupKey);
			if (group == null) {
				group = { teamKey: teamKey, numbers: new Map() };
				byTeam.set(groupKey, group);
			}

			let indices = group.numbers.get(number);
			if (indices == null) {
				indices = [];
				group.numbers.set(number, indices);
			}
			indices.push(index);
		}

		const requests = [...byTeam.values()].flatMap(({ teamKey, numbers }) =>
			chunk([...numbers], linearIssuesEtagMaxNumbers).map(entries => ({ teamKey: teamKey, entries: entries })),
		);
		if (requests.length) {
			const api = await this.getProvidersApi();
			const tokenWithInfo = toTokenWithInfo(this.id, session);
			const answers = await mapSettledBounded(requests, providerFanOutConcurrency, r =>
				api.getLinearIssuesEtagFields(
					tokenWithInfo,
					r.teamKey,
					r.entries.map(([number]) => number),
				),
			);

			for (const [i, answer] of answers.entries()) {
				const { teamKey, entries } = requests[i];
				if (answer.status === 'rejected') {
					failed = true;
					for (const [, indices] of entries) {
						for (const index of indices) {
							slots[index] = answer;
						}
					}
					continue;
				}

				// By number, never by position: Linear returns the issues in its own order, and only the ones it found.
				const byNumber = new Map<number, LinearIssueEtagNode>();
				for (const issue of answer.value) {
					byNumber.set(issue.number, issue);
				}

				for (const [number, indices] of entries) {
					const issue = byNumber.get(number);
					let slot: PromiseSettledResult<IssueEtagFields | undefined>;
					if (
						typeof issue?.identifier !== 'string' ||
						issue.identifier.toUpperCase() !== `${teamKey}-${number}`
					) {
						slot = { status: 'rejected', reason: new Error(`Linear did not return ${teamKey}-${number}`) };
					} else if (issue.trashed === true) {
						slot = { status: 'fulfilled', value: undefined };
						answered = true;
					} else {
						try {
							slot = { status: 'fulfilled', value: toLinearIssueEtagFields(issue) };
							answered = true;
						} catch (ex) {
							slot = { status: 'rejected', reason: ex };
							failed = true;
						}
					}

					for (const index of indices) {
						slots[index] = slot;
					}
				}
			}
		}

		return answered || failed ? slots : undefined;
	}

	private async getRawProviderIssue(
		session: ProviderAuthenticationSession,
		resource: ResourceDescriptor,
		id: string,
	): Promise<ProviderIssue | undefined> {
		if (!isIssueResourceDescriptor(resource)) {
			Logger.error(undefined, 'getProviderIssue: resource is not an IssueResourceDescriptor');
			return undefined;
		}

		return this.getVisibleProviderIssue(session, resource.id, id);
	}

	private async getVisibleProviderIssue(
		session: ProviderAuthenticationSession,
		resourceId: string,
		id: string,
	): Promise<ProviderIssue | undefined> {
		const api = await this.getProvidersApi();
		const token = toTokenWithInfo(this.id, session);
		const issue = await api.getIssue(token, { resourceId: resourceId, number: id });
		if (issue?.trashed === true) return undefined;
		if (issue?.closedDate != null && issue.trashed == null) {
			throw new Error('Linear did not return trash status for the requested archived issue');
		}

		return issue;
	}

	private getIssueAutolinkLikeUrl(issue: ProviderIssue): string | null {
		const url = issue.url;
		if (url == null) return null;

		const lastSegment = url.split('/').pop();
		if (!lastSegment || issue.number === lastSegment) {
			return url;
		}
		return url.substring(0, url.length - lastSegment.length - 1);
	}
}

function getTeamAutolinks(
	organization: LinearOrganizationDescriptor,
	teams: readonly LinearTeamDescriptor[],
): AutolinkReference[] {
	return teams.flatMap(team =>
		createIssueAutolinkReferences(team.key, `${organization.url}/issue/${team.key}-<num>`, organization),
	);
}
