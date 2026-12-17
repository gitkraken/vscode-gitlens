import type { CollectionMetadata, CollectionScopeFailure, IssueProjectMembership } from '@gitkraken/provider-apis';
import type { Account } from '@gitlens/git/models/author.js';
import type { Issue, IssueProject, IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type { IssueResourceDescriptor, ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { isIssueResourceDescriptor } from '@gitlens/git/utils/resourceDescriptor.utils.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { Logger } from '@gitlens/utils/logger.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { ConfiguredIntegrationDescriptor, ProviderAuthenticationSession } from '../authentication/models.js';
import { toTokenWithInfo } from '../authentication/models.js';
import { throwIfCallerContractError, toCollectionScopeFailure } from '../collectionMetadata.js';
import { IntegrationReadUnavailableError, toError } from '../errors.js';
import type {
	AccountWideIssuesResult,
	IssuesForProjectOptions,
	ProjectIssuesDrain,
	ProjectIssuesRequest,
	ProviderIssueSearchPage,
	SearchMyIssuesOptions,
} from '../models/issueReads.js';
import { groupProjectIssuesSearches, IssuesIntegration } from '../models/issuesIntegration.js';
import type { AsanaTaskWriteConnection } from './asanaTaskWriteTransport.js';
import { providersMetadata } from './metadata.js';
import type { ProviderApiCollectionResult, ProviderIssue, ProviderRepoInput } from './models.js';
import { fromProviderIssue, toIssueProviderState, toIssueShape, toProviderIssueStates } from './models.js';
import type { AsanaSearchSegment } from './utils/asanaIssueSearch.js';
import { searchAsanaIssuesPage } from './utils/asanaIssueSearch.js';
import { collectProviderPagedResult, mergeCollectionMetadata } from './utils/providerPaging.js';

const metadata = providersMetadata.asana;
type AsanaIntegrationId = typeof metadata.id;
const authProvider = Object.freeze({ id: metadata.id, scopes: metadata.scopes });
/** Long enough to span one tracker read, short enough that a profile change shows on the next. */
const recentAccountTTL = 60 * 1000;
/** The workspace and project discovery backstop: provider-apis pages them 100 at a time, so 2,000 of each. */
const maxDiscoveryPages = 20;
/** The task drain's backstop, per project or per workspace: 1,000 tasks at the SDK's 100-per-page. */
const maxTaskPages = 10;

/** An Asana project, naming the workspace it belongs to so its tasks can be encoded and its account resolved. */
export interface AsanaProjectDescriptor extends IssueResourceDescriptor {
	resourceId: string;
	resourceName: string;
}

export class AsanaIntegration extends IssuesIntegration<AsanaIntegrationId> {
	readonly authProvider: IntegrationAuthenticationProviderDescriptor = authProvider;

	async getTaskWriteConnection(
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
	): Promise<AsanaTaskWriteConnection | undefined> {
		const pinned = await this.getPinnedWriteSession(connection, isSelectionCurrent);
		if (pinned == null) return undefined;

		return {
			accessToken: pinned.session.accessToken,
			scopes: pinned.session.scopes,
			isCurrent: pinned.isCurrent,
			isRetired: pinned.isRetired,
		};
	}

	override get id(): AsanaIntegrationId {
		return metadata.id;
	}
	protected override get key(): 'asana' {
		return 'asana';
	}
	override get name(): string {
		return metadata.name;
	}
	override get domain(): string {
		return metadata.domain;
	}

	/**
	 * Always asks Asana: the host's current-account cache decides when this runs. An Asana user is the same in every
	 * workspace, so the answer is lent briefly to the per-workspace lookup a tracker read makes right after it.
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

	protected override getProviderAccountForResource(
		session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
	): Promise<Account | undefined> {
		return this._recentAccounts.getOrCreate(session.accessToken, () => this.fetchAccount(session), {
			evictWhen: account => account == null,
		});
	}

	protected override clearDiscoveryCaches(): void {
		this._recentAccounts.clear();
	}

	private readonly _recentAccounts = new PromiseCache<string, Account | undefined>({
		capacity: 10,
		createTTL: recentAccountTTL,
	});

	private async fetchAccount(session: ProviderAuthenticationSession): Promise<Account | undefined> {
		const api = await this.getProvidersApi();
		const user = await api.getAsanaCurrentUser(toTokenWithInfo(this.id, session));
		if (user == null) return undefined;

		return {
			provider: this,
			id: user.id,
			name: user.name ?? undefined,
			// Asana has no usernames; the SDK reports the display name as the handle.
			username: user.username ?? undefined,
			email: user.email ?? undefined,
			avatarUrl: user.avatarUrl ?? undefined,
		};
	}

	protected override async getProviderResourcesForUser(
		session: ProviderAuthenticationSession,
	): Promise<IssueResourceDescriptor[] | undefined> {
		const workspaces = await this.readWorkspaces(session);
		// Resource discovery has no completeness to report, so a user past the backstop is logged rather than refused:
		// the workspaces read still hold their projects.
		if (workspaces.metadata != null) {
			Logger.warn(`Asana workspace discovery stopped after ${workspaces.values.length} workspaces`);
		}
		return workspaces.values;
	}

	private async readWorkspaces(
		session: ProviderAuthenticationSession,
	): Promise<ProviderApiCollectionResult<IssueResourceDescriptor>> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const workspaces = await collectProviderPagedResult(
			cursor => api.getAsanaWorkspacesForCurrentUser(tokenWithInfo, { cursor: cursor }),
			maxDiscoveryPages,
		);
		const values = workspaces.values.map(w => ({ key: w.id, id: w.id, name: w.name }));
		const metadata =
			workspaces.truncated && !workspaces.metadata?.omissions?.length
				? mergeCollectionMetadata(workspaces.metadata, {
						completeness: 'partial',
						omissions: [{ kind: 'pagination-incomplete', scope: { providerId: this.id } }],
					})
				: workspaces.metadata;
		return metadata != null && metadata.completeness !== 'complete'
			? { values: values, metadata: metadata }
			: { values: values };
	}

	protected override async getProviderProjectsForResources(
		session: ProviderAuthenticationSession,
		resources: ResourceDescriptor[],
	): Promise<AsanaProjectDescriptor[] | undefined> {
		return (await this.getProviderProjectsForResourcesWithMetadata(session, resources)).values;
	}

	/**
	 * Each workspace's unarchived projects, drained per workspace. A workspace whose drain failed or ran out of pages
	 * keeps what it read and is recorded in the metadata, so one large or unreadable workspace doesn't hide the rest.
	 */
	protected override async getProviderProjectsForResourcesWithMetadata(
		session: ProviderAuthenticationSession,
		resources: ResourceDescriptor[],
	): Promise<ProviderApiCollectionResult<AsanaProjectDescriptor>> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);

		const values: AsanaProjectDescriptor[] = [];
		let collectionMetadata: CollectionMetadata | undefined;
		for (const workspace of resources.filter(isIssueResourceDescriptor)) {
			const scope: CollectionScopeFailure['scope'] = { providerId: this.id, resourceId: workspace.id };
			const projects = await collectProviderPagedResult(
				cursor => api.getAsanaProjectsForWorkspace(tokenWithInfo, workspace.id, { cursor: cursor }),
				maxDiscoveryPages,
				scope,
			);
			values.push(
				...projects.values.map(p => ({
					key: p.id,
					id: p.id,
					name: p.name,
					resourceId: workspace.id,
					resourceName: workspace.name,
				})),
			);
			collectionMetadata = mergeCollectionMetadata(
				collectionMetadata,
				projects.truncated && !projects.metadata?.failures?.length
					? mergeCollectionMetadata(projects.metadata, {
							completeness: 'partial',
							omissions: [{ kind: 'pagination-incomplete', scope: scope }],
						})
					: projects.metadata,
			);
		}

		return collectionMetadata != null ? { values: values, metadata: collectionMetadata } : { values: values };
	}

	protected override async getProviderIssuesForProject(
		session: ProviderAuthenticationSession,
		project: ResourceDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<IssueShape[] | undefined> {
		return (await this.getProviderIssuesForProjectWithTruncation(session, project, options))?.values;
	}

	/**
	 * A project's tasks, narrowed to the viewer's by assignee after the drain: Asana's task list takes a project or
	 * an assignee, never both. So a user-scoped read of a busy project spends its page budget on other people's
	 * tasks, and a truncated one can't be recovered by a narrower scope.
	 */
	protected override async getProviderIssuesForProjectWithTruncation(
		session: ProviderAuthenticationSession,
		project: ResourceDescriptor,
		options?: IssuesForProjectOptions,
	): Promise<ProjectIssuesDrain | undefined> {
		if (!isAsanaProjectDescriptor(project)) return undefined;

		let viewerId: string | undefined;
		if (options?.user != null) {
			viewerId = options.userId ?? (await this.getProviderAccountForResource(session, project))?.id;
			// Without the viewer the read can't be scoped to "my issues": the unfiltered project would leak everyone
			// else's tasks, and an empty list would read as "nothing assigned to me".
			if (viewerId == null) {
				throw new IntegrationReadUnavailableError(
					metadata.name,
					'could not resolve the current user to scope issues to',
				);
			}
		}

		const drain = await this.drainTasks(session, { projectId: project.id }, options, {
			providerId: this.id,
			resourceId: project.resourceId,
			projectId: project.id,
		});

		const issueProject = toIssueProject(project);
		const values = drain.values.flatMap(issue => {
			if (viewerId != null && !issue.assignees.some(a => a.id === viewerId)) return [];

			const shape = toIssueShape(issue, this, { projection: 'project' });
			return shape == null ? [] : [{ ...shape, project: issueProject } satisfies IssueShape];
		});

		return drain.truncated
			? { values: values, truncated: true, recovery: 'none', metadata: drain.metadata }
			: { values: values, truncated: false, metadata: drain.metadata };
	}

	/**
	 * Searches every project of one workspace together when the read is scoped to the viewer: Asana's "my tasks" read
	 * takes the workspace and the assignee, so one drain answers all of them, where reading project by project would
	 * drain every task of every project only to keep the viewer's.
	 */
	protected override getProjectIssuesSearches(
		requests: readonly ProjectIssuesRequest<ResourceDescriptor>[],
	): number[][] | undefined {
		return groupProjectIssuesSearches(requests, ({ project, options }) =>
			options.user != null && isAsanaProjectDescriptor(project)
				? [
						project.resourceId,
						options.user,
						options.userId ?? '',
						options.sort ?? '',
						options.state ?? '',
						options.filters?.join(',') ?? '',
					].join('\0')
				: undefined,
		);
	}

	/**
	 * The viewer's tasks in one workspace, split into the requested projects. A task outside them (in another project,
	 * or in none, only in the user's My Tasks) belongs to no project of this read and is left out.
	 *
	 * A task can be in several projects (a sprint board and each customer's own board, say), and an unscoped task read
	 * reports only the first one Asana lists as its `project`. So it is filed under every requested project among its
	 * memberships (`projectMemberships`), with its section in that project as its state, as the per-project fallback
	 * would list it.
	 */
	protected override async searchProviderProjectIssues(
		session: ProviderAuthenticationSession,
		requests: readonly ProjectIssuesRequest<ResourceDescriptor>[],
	): Promise<IssueShape[][] | undefined> {
		const projects = requests.map(request => request.project).filter(isAsanaProjectDescriptor);
		if (projects.length !== requests.length) return undefined;

		// Every request of a search shares the workspace and every option read here (see `getProjectIssuesSearches`).
		const { options } = requests[0];
		const drain = await this.drainTasks(
			session,
			{ workspaceId: projects[0].resourceId },
			options,
			// Never published: an incomplete search is read again project by project, which records its own failures.
			{ providerId: this.id, resourceId: projects[0].resourceId },
		);
		// An incomplete search says nothing about which of its projects it covered, so only the per-project reads can
		// report each one's completeness.
		if (drain.truncated || (drain.metadata != null && drain.metadata.completeness !== 'complete')) {
			return undefined;
		}

		const indexById = new Map(projects.map((project, index) => [project.id, index]));
		const split = projects.map((): IssueShape[] => []);
		for (const task of drain.values) {
			const shape = toIssueShape(task, this, { projection: 'project' });
			if (shape == null) continue;

			// Only the section differs between a task's projects: whether it is closed is the task's own.
			for (const { index, state } of toRequestedProjectPlacements(task, indexById)) {
				split[index].push({
					...shape,
					project: toIssueProject(projects[index]),
					providerState: toIssueProviderState(state),
				});
			}
		}
		return split;
	}

	protected override async searchProviderIssuesPage(
		session: ProviderAuthenticationSession,
		options: { repos?: ProviderRepoInput[]; org?: string; criteria?: IssueSearchCriteria; cursor?: string },
	): Promise<ProviderIssueSearchPage | undefined> {
		const discovery = await this.readWorkspaces(session);
		const workspaces = discovery.values;
		const namespaces = new Set(options.repos?.map(repo => repo.namespace));
		const selected = workspaces.filter(
			w => (!options.org || w.id === options.org) && (namespaces.size === 0 || namespaces.has(w.id)),
		);

		let projects: ProviderApiCollectionResult<AsanaProjectDescriptor> | undefined;
		let segments: AsanaSearchSegment[];
		if (options.repos?.length) {
			projects = await this.getProviderProjectsForResourcesWithMetadata(session, selected);
			segments = selected.flatMap(workspace => {
				const projectIds = projects!.values
					.filter(
						p =>
							p.resourceId === workspace.id &&
							options.repos!.some(repo => repo.namespace === workspace.id && repo.name === p.id),
					)
					.map(p => p.id);
				return projectIds.length > 0 ? [{ workspaceId: workspace.id, projectIds: projectIds }] : [];
			});
		} else {
			segments = selected.map(workspace => ({ workspaceId: workspace.id }));
		}

		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		return searchAsanaIssuesPage(this, segments, {
			connectionId: session.id,
			accountId: session.account.id,
			criteria: options.criteria,
			cursor: options.cursor,
			metadata: mergeCollectionMetadata(discovery.metadata, projects?.metadata),
			assignee: async () => (await this.getProviderAccountForResource(session, selected[0]))?.id,
			getIssue: taskId => api.getAsanaIssue(tokenWithInfo, taskId),
			searchPage: input => api.searchAsanaIssuesForWorkspace(tokenWithInfo, input),
			toShape: (issue, segment) => {
				const shape = toIssueShape(issue, this, { projection: 'search' });
				if (shape == null) return undefined;

				const membership = issue.projectMemberships?.find(
					m => segment.projectIds?.includes(m.project.id) === true,
				);
				const requested =
					membership != null ? projects?.values.find(p => p.id === membership.project.id) : undefined;
				if (membership != null && requested != null) {
					return {
						...shape,
						project: toIssueProject(requested),
						providerState: toIssueProviderState(getProjectMembershipState(issue, membership)),
					};
				}

				const workspace = workspaces.find(w => w.id === segment.workspaceId)!;
				return { ...shape, project: toAsanaIssueProject(issue, workspace) };
			},
		});
	}

	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		resources?: ResourceDescriptor[],
		cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		return (await this.searchProviderMyIssuesWithTruncation(session, resources, cancellation))?.values;
	}

	/**
	 * The tasks assigned to the viewer, one drain per workspace (Asana requires the workspace alongside the
	 * assignee). Reads every workspace the user belongs to unless `resources` names some. A workspace that can't be
	 * read is recorded in the metadata and the others are still returned; only when none could be read does the read
	 * throw. Cancellation stops between workspaces and is not reported as truncation: the caller asked for the read to
	 * stop.
	 */
	protected override async searchProviderMyIssuesWithTruncation(
		session: ProviderAuthenticationSession,
		resources?: ResourceDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyIssuesOptions,
	): Promise<AccountWideIssuesResult | undefined> {
		const workspaces = (resources ?? (await this.getProviderResourcesForUser(session)) ?? []).filter(
			isIssueResourceDescriptor,
		);

		const values: IssueShape[] = [];
		let truncated = false;
		let collectionMetadata: CollectionMetadata | undefined;
		let firstError: Error | undefined;
		let workspacesRead = 0;
		for (const workspace of workspaces) {
			if (cancellation?.aborted) break;

			const scope: CollectionScopeFailure['scope'] = { providerId: this.id, resourceId: workspace.id };
			let drain: Awaited<ReturnType<AsanaIntegration['drainTasks']>>;
			try {
				drain = await this.drainTasks(session, { workspaceId: workspace.id }, options, scope);
			} catch (ex) {
				if (isCancellationError(ex)) throw ex;

				throwIfCallerContractError(ex);

				firstError ??= toError(ex);
				truncated = true;
				collectionMetadata = mergeCollectionMetadata(collectionMetadata, {
					completeness: 'partial',
					failures: [toCollectionScopeFailure(scope, ex)],
				});
				continue;
			}
			workspacesRead++;
			truncated ||= drain.truncated;
			collectionMetadata = mergeCollectionMetadata(collectionMetadata, drain.metadata);
			for (const issue of drain.values) {
				const shape = toIssueShape(issue, this, { projection: 'account' });
				if (shape != null) {
					values.push({ ...shape, project: toAsanaIssueProject(issue, workspace) });
				}
			}
		}

		// Every workspace failed: an empty "my issues" would read as "nothing assigned to me".
		if (workspacesRead === 0 && firstError != null) throw firstError;

		return { values: values, truncated: truncated, metadata: collectionMetadata };
	}

	/**
	 * Follows a task read's cursor up to {@link maxTaskPages}. `truncated` is set when the backstop stopped it with
	 * pages left, or when a page after the first failed (recorded under `scope`, keeping the prefix). A failure on the
	 * first page throws, so the caller sees an error rather than an empty success.
	 */
	private async drainTasks(
		session: ProviderAuthenticationSession,
		read: { projectId: string } | { workspaceId: string },
		options: Pick<IssuesForProjectOptions, 'state' | 'sort'> | undefined,
		scope: CollectionScopeFailure['scope'],
	): Promise<{ values: ProviderIssue[]; truncated: boolean; metadata?: CollectionMetadata }> {
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const states = toProviderIssueStates(options?.state);
		let pagesRead = 0;
		let firstPageError: Error | undefined;
		const drain = await collectProviderPagedResult(
			async cursor => {
				const pageOptions = { cursor: cursor, states: states, sort: options?.sort };
				try {
					const page = await ('projectId' in read
						? api.getAsanaIssuesForProject(tokenWithInfo, read.projectId, pageOptions)
						: api.getAsanaIssuesForCurrentUser(tokenWithInfo, read.workspaceId, pageOptions));
					pagesRead++;
					return page;
				} catch (ex) {
					if (pagesRead === 0) {
						firstPageError = toError(ex);
					}
					throw ex;
				}
			},
			maxTaskPages,
			scope,
		);
		if (firstPageError != null) throw firstPageError;

		return { values: drain.values, truncated: drain.truncated === true, metadata: drain.metadata };
	}

	protected override getProviderLinkedIssueOrPullRequest(
		_session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
		_id: { id: string; key: string },
		_type: undefined | IssueOrPullRequestType,
	): Promise<IssueOrPullRequest | undefined> {
		// Asana task references are gids in a permalink URL, never a short key a commit message would carry.
		return Promise.resolve(undefined);
	}

	/** `resource` is the task's workspace; `id` is the task gid, which is also what an Asana issue reports as its id. */
	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		resource: ResourceDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		if (!isIssueResourceDescriptor(resource)) return undefined;

		const api = await this.getProvidersApi();
		const issue = await api.getAsanaIssue(toTokenWithInfo(this.id, session), id);
		return issue != null
			? fromProviderIssue(issue, this, { projection: 'point', project: toAsanaIssueProject(issue, resource) })
			: undefined;
	}
}

function isAsanaProjectDescriptor(project: ResourceDescriptor): project is AsanaProjectDescriptor {
	return isIssueResourceDescriptor(project) && typeof project.resourceId === 'string';
}

/**
 * Each requested project a task is in, by its index in the read, with the task's state as that project would list it:
 * its section there, since the unscoped read reports the first membership's.
 */
function toRequestedProjectPlacements(
	issue: ProviderIssue,
	indexById: ReadonlyMap<string, number>,
): { index: number; state: ProviderIssue['state'] }[] {
	const memberships = issue.projectMemberships;
	if (memberships == null) {
		const index = issue.project?.id != null ? indexById.get(issue.project.id) : undefined;
		return index != null ? [{ index: index, state: issue.state }] : [];
	}

	const placements: { index: number; state: ProviderIssue['state'] }[] = [];
	for (const membership of memberships) {
		const index = indexById.get(membership.project.id);
		if (index == null || placements.some(p => p.index === index)) continue;

		placements.push({ index: index, state: getProjectMembershipState(issue, membership) });
	}
	return placements;
}

/**
 * Mirrors provider-apis' state for a task read scoped to the membership's project; the parity test in `asana.test.ts`
 * runs both through provider-apis' own normalization to keep them agreeing.
 */
function getProjectMembershipState(issue: ProviderIssue, membership: IssueProjectMembership): ProviderIssue['state'] {
	if (issue.project?.id === membership.project.id) return issue.state;

	const completed = issue.closedDate != null;
	if (membership.section != null) {
		return {
			id: membership.section.id,
			name: membership.section.name,
			color: null,
			...(completed ? { category: 'DONE' as const } : {}),
		};
	}
	return completed ? { name: 'Completed', color: null, category: 'DONE' } : null;
}

function toIssueProject(project: AsanaProjectDescriptor): IssueProject {
	return { id: project.id, name: project.name, resourceId: project.resourceId, resourceName: project.resourceName };
}

/**
 * The project an issue read outside a project reports. An Asana issue entity identifier is keyed by the task's
 * workspace, which the SDK reports beside the project rather than in it, so this always names the workspace as the
 * resource. A task in no project (only in someone's My Tasks) reports the workspace as its project too, so its
 * branch associations stay round-trippable.
 */
function toAsanaIssueProject(issue: ProviderIssue, workspace: IssueResourceDescriptor): IssueProject {
	const resourceId = issue.workspaceId ?? workspace.id;
	const resourceName = resourceId === workspace.id ? workspace.name : '';
	return issue.project?.id != null
		? { id: issue.project.id, name: issue.project.name, resourceId: resourceId, resourceName: resourceName }
		: { id: resourceId, name: resourceName, resourceId: resourceId, resourceName: resourceName };
}
