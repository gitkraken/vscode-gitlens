import type { Account } from '@gitlens/git/models/author.js';
import type { Issue, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest, IssueOrPullRequestType } from '@gitlens/git/models/issueOrPullRequest.js';
import type { IssueResourceDescriptor, ResourceDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { isIssueResourceDescriptor } from '@gitlens/git/utils/resourceDescriptor.utils.js';
import { PromiseCache } from '@gitlens/utils/promiseCache.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { ConfiguredIntegrationDescriptor, ProviderAuthenticationSession } from '../authentication/models.js';
import { toTokenWithInfo } from '../authentication/models.js';
import { ObservedAuthenticationProvider } from '../authentication/observedAuthenticationProvider.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { IntegrationReadUnavailableError } from '../errors.js';
import type { IssuesForProjectOptions, ProjectIssuesDrain } from '../models/issueReads.js';
import { IssuesIntegration } from '../models/issuesIntegration.js';
import { providersMetadata } from './metadata.js';
import { fromProviderIssue, toIssueShape } from './models.js';
import type { TrelloCardWriteConnection } from './trelloCardWriteTransport.js';

const metadata = providersMetadata[IssuesCloudHostIntegrationId.Trello];
const authProvider = Object.freeze({ id: metadata.id, scopes: metadata.scopes });
/** Long enough to span one tracker read, short enough that a profile change shows on the next. */
const recentAccountTTL = 60 * 1000;

/** A Trello board, surfaced as both a "resource" (org analogue) and a "project" for issue reads. */
export interface TrelloBoardDescriptor extends IssueResourceDescriptor {}

export class TrelloIntegration extends IssuesIntegration<IssuesCloudHostIntegrationId.Trello> {
	readonly authProvider: IntegrationAuthenticationProviderDescriptor = authProvider;

	async getCardWriteConnection(
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
	): Promise<TrelloCardWriteConnection | undefined> {
		if (!isSelectionCurrent()) return undefined;

		const { id, cloud } = connection;
		const provider = await this.authenticationService.get(this.id);
		const capture =
			provider instanceof ObservedAuthenticationProvider
				? provider.captureRelationshipSession({
						...this.authProviderDescriptor,
						connectionId: id,
						cloud: cloud,
					})
				: undefined;
		const session = await this.resolveReadSessionOrThrow(id, undefined, cloud);
		if (session?.id !== id || session.cloud !== cloud || !session.accessToken) return undefined;

		const appKey = this.appKeyFor(session);
		if (!appKey) return undefined;

		const tracked = this.trackWriteSession(session, { cloud: cloud, observeHostChanges: true });
		const currency =
			capture?.(session) ??
			(await this.authenticationService.trackStoredRelationshipSession(this.id, session, {
				throwOnLookupError: true,
			}));
		if (currency == null) return undefined;

		const isRetired = () =>
			!isSelectionCurrent() || !this.isIntegrationAccessEnabled() || tracked.isRetired() || !currency.isCurrent();
		return { appKey: appKey, accessToken: session.accessToken, isCurrent: currency.verify, isRetired: isRetired };
	}

	override get id(): IssuesCloudHostIntegrationId.Trello {
		return IssuesCloudHostIntegrationId.Trello;
	}
	protected override get key(): 'trello' {
		return 'trello';
	}
	override get name(): string {
		return metadata.name;
	}
	override get domain(): string {
		return metadata.domain;
	}

	/** The Trello client requires the app key paired with the token; a session without one can't read. */
	private appKeyFor(session: ProviderAuthenticationSession): string | undefined {
		return session.appKey;
	}

	/**
	 * Resolves the app key or throws — a session that authenticated but carries no app key can't read Trello,
	 * and must be surfaced as a broken read (warning + fetchFailed) rather than an empty account.
	 */
	private requireAppKey(session: ProviderAuthenticationSession): string {
		const appKey = this.appKeyFor(session);
		if (appKey == null) {
			throw new IntegrationReadUnavailableError(metadata.name, 'missing app key (session has no appKey)');
		}
		return appKey;
	}

	/**
	 * Always asks Trello: the host's current-account cache decides when this runs. The member lookup is
	 * account-wide, so the answer is lent briefly to the per-board lookup a tracker read makes right after it.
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
		return this.fetchAccount(session, this.requireAppKey(session));
	}

	protected override async getProviderAccountForResource(
		session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
	): Promise<Account | undefined> {
		const appKey = this.requireAppKey(session);
		return this._recentAccounts.getOrCreate(session.accessToken, () => this.fetchAccount(session, appKey), {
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

	private async fetchAccount(
		session: ProviderAuthenticationSession,
		appKey: string = this.requireAppKey(session),
	): Promise<Account | undefined> {
		const api = await this.getProvidersApi();
		const user = await api.getTrelloCurrentUser(toTokenWithInfo(this.id, session), appKey);
		if (user == null) return undefined;

		return {
			provider: this,
			id: user.id,
			name: user.name,
			username: user.username,
			email: user.email,
			avatarUrl: user.avatarUrl ?? undefined,
		};
	}

	protected override async getProviderResourcesForUser(
		session: ProviderAuthenticationSession,
	): Promise<TrelloBoardDescriptor[] | undefined> {
		const appKey = this.requireAppKey(session);

		const api = await this.getProvidersApi();
		const boards = await api.getTrelloBoardsForCurrentUser(toTokenWithInfo(this.id, session), appKey);
		return boards?.map(b => ({ key: b.id, id: b.id, name: b.name }));
	}

	protected override getProviderProjectsForResources(
		_session: ProviderAuthenticationSession,
		resources: ResourceDescriptor[],
	): Promise<TrelloBoardDescriptor[] | undefined> {
		// Trello boards are both the resource and the project scope, so projects are the boards themselves.
		return Promise.resolve(
			resources.filter(isIssueResourceDescriptor).map(r => ({ key: r.key, id: r.id, name: r.name })),
		);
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
		// A non-issue descriptor genuinely has nothing to read (empty), but a missing app key is a broken read.
		if (!isIssueResourceDescriptor(project)) return undefined;

		// The board read always excludes archived cards, and a card has no other state, so only open cards can be
		// read. Refused rather than ignored: answering `closed` with the open cards would publish them as closed.
		if (options?.state != null && options.state !== 'open') {
			throw new IntegrationReadUnavailableError(metadata.name, `issue state '${options.state}' is not supported`);
		}

		const appKey = this.requireAppKey(session);

		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);

		// Enrich issues with their board list names (card status), mirroring gitkraken.dev's Trello reads.
		const lists = await api.getTrelloListsForBoard(tokenWithInfo, appKey, project.id);
		const trelloBoardListsById = lists?.reduce<Record<string, { name: string }>>((acc, list) => {
			acc[list.id] = { name: list.name };
			return acc;
		}, {});
		const boardProject = {
			id: project.id,
			name: project.name,
			resourceId: project.id,
			resourceName: project.name,
		};

		const result = await api.getTrelloIssuesForBoard(tokenWithInfo, appKey, project.id, {
			assigneeLogins: options?.user != null ? [options.user] : undefined,
			trelloBoardListsById: trelloBoardListsById,
			sort: options?.sort,
		});

		const values = result.values.flatMap(issue => {
			const mapped = toIssueShape(issue, this, { projection: 'project' });
			return mapped == null ? [] : [{ ...mapped, project: boardProject } satisfies IssueShape];
		});

		// Trello's search caps results and reports the cap through `metadata.completeness` (partial/unknown),
		// never a cursor. Surface that as terminal truncation; there is no next page to fetch, so retrying the
		// same read cannot recover the omitted cards (D11).
		const truncated = result.metadata != null && result.metadata.completeness !== 'complete';
		return truncated
			? { values: values, truncated: true, recovery: 'none', metadata: result.metadata }
			: { values: values, truncated: false, metadata: result.metadata };
	}

	protected override searchProviderMyIssues(
		_session: ProviderAuthenticationSession,
		_resources?: ResourceDescriptor[],
		_cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		// Trello has no cross-board "issues assigned to me" endpoint; issues are read per board via
		// getIssuesForProject. Callers that need them enumerate boards first.
		return Promise.resolve(undefined);
	}

	protected override getProviderLinkedIssueOrPullRequest(
		_session: ProviderAuthenticationSession,
		_resource: ResourceDescriptor,
		_id: { id: string; key: string },
		_type: undefined | IssueOrPullRequestType,
	): Promise<IssueOrPullRequest | undefined> {
		return Promise.resolve(undefined);
	}

	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		resource: ResourceDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		if (!isIssueResourceDescriptor(resource)) return undefined;

		const appKey = this.requireAppKey(session);
		const api = await this.getProvidersApi();
		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const lists = await api.getTrelloListsForBoard(tokenWithInfo, appKey, resource.id);
		const trelloBoardListsById = lists?.reduce<Record<string, { name: string }>>((acc, list) => {
			acc[list.id] = { name: list.name };
			return acc;
		}, {});

		// Branch-association round-trips use the encoded entity identifier's stable Trello card id. Resolve that
		// directly so large boards don't require a capped whole-board scan; keep a numeric idShort fallback so
		// legacy/manual callers that still pass the board-local display number continue to resolve.
		let issue = await api.getTrelloCard(tokenWithInfo, appKey, id, {
			trelloBoardListsById: trelloBoardListsById,
		});
		if (issue == null && /^[0-9]+$/.test(id)) {
			issue = (
				await api.getTrelloIssuesForBoard(tokenWithInfo, appKey, resource.id, {
					trelloBoardListsById: trelloBoardListsById,
				})
			).values.find(issue => issue.number === id);
		}

		return issue != null
			? fromProviderIssue(issue, this, {
					projection: 'point',
					project: {
						id: resource.id,
						name: resource.name,
						resourceId: resource.id,
						resourceName: resource.name,
					},
				})
			: undefined;
	}
}
