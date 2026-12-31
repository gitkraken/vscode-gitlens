import { AzureDevOps, BitbucketServer, GitHub, GitIssueState, makeProviderAPIs } from '@gitkraken/provider-apis';
import type {
	AzureDevOpsRestResource,
	AzureDevOpsRestResourceInfo,
	AzureWorkItemHtmlField,
	AzureWorkItemTypeStates,
	CollectionMetadata,
	GitHubGetIssueClonePrefillInput,
	GitHubIssueClonePrefillResult,
	GitHubIssueRelationshipOptions,
	GitHubIssueStatusContext,
	GitHubIssueStatusMutation,
	GitHubIssueStatusSnapshot,
	GitHubIssueTypeCatalog,
	GitPullRequestState,
	GraphQLError,
	GraphQLErrors,
	TrelloBoard,
	TrelloList,
} from '@gitkraken/provider-apis';
import { copyReadProvenance } from '@gitkraken/provider-apis/read-provenance';
import type { GitHubIssueDelete, GitHubIssueMilestone } from '@gitlens/git-github/api/issueWrites.js';
import type { IssueProviderState } from '@gitlens/git/models/issue.js';
import type { PullRequest, PullRequestMergeMethod } from '@gitlens/git/models/pullRequest.js';
import { base64 } from '@gitlens/utils/base64.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import { Logger } from '@gitlens/utils/logger.js';
import type { PagedResult } from '@gitlens/utils/paging.js';
import { mapSettledBounded } from '@gitlens/utils/promise.js';
import type {
	IntegrationAuthenticationService,
	TrackedSession,
} from '../authentication/integrationAuthenticationService.js';
import type { ProviderAuthenticationSession, TokenOptInfo, TokenWithInfo } from '../authentication/models.js';
import { toTokenWithInfo } from '../authentication/models.js';
import { isIncompleteCollection, toCollectionScopeFailure, withValidSkippedItems } from '../collectionMetadata.js';
import type { IntegrationIds } from '../constants.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
} from '../constants.js';
import { RequestNotFoundError, toError } from '../errors.js';
import type {
	AzurePullRequestCreateCapabilityOptions,
	AzureServerPullRequestWriteScope,
} from '../models/azurePullRequestWrites.js';
import type { BitbucketPullRequestCreateCapabilityOptions } from '../models/bitbucketPullRequestWrites.js';
import type { BitbucketServerPullRequestWriteScope } from '../models/bitbucketServerPullRequestWrites.js';
import type { GitHubIssueAssignableUsersOptions, GitHubIssueAssignee } from '../models/githubIssueAssignees.js';
import type { IssueTrackerWriteConnection } from '../models/issueTrackerWrites.js';
import type { ProviderPullRequestCount, ProviderPullRequestSearchPage } from '../models/pullRequestReads.js';
import type { AzureServerWorkItemWriteScope, AzureServicesWorkItemWriteScope } from '../models/workItemWrites.js';
import type { AzurePullRequest, AzureWorkItemEtagRead, AzureWorkItemResponse } from './azure/models.js';
import {
	azureIssueStateCategory,
	azureWorkItemEtagFieldNames,
	encodeAzurePathSegment,
	fromAzureWorkItemToProviderIssue,
	toAzureWorkItemDescriptionFields,
} from './azure/models.js';
import { AzureWorkItemDescriptionsCache } from './azure/workItemDescriptions.js';
import type { AzureWorkItemStatesScope } from './azure/workItemStateCategories.js';
import {
	AzureWorkItemStatesCache,
	getAzureWorkItemTypeStatesUrl,
	getAzureWorkItemTypesUrl,
	requireAzureWorkItemStateCategories,
	resolveAzureWorkItemStateCategory,
} from './azure/workItemStateCategories.js';
import { AzurePullRequestWriteError } from './azurePullRequestWriteErrors.js';
import { AzurePullRequestWriter } from './azurePullRequestWrites.js';
import { WorkItemWriteNotDispatchedError } from './azureWorkItemWriteErrors.js';
import { AzureWorkItemWriter } from './azureWorkItemWrites.js';
import { requestBitbucketServerProjects, requestBitbucketServerRepositories } from './bitbucket-server/discovery.js';
import {
	countBitbucketServerPullRequests,
	searchBitbucketServerPullRequestsPage,
} from './bitbucket-server/pullRequestSearch.js';
import { BitbucketPullRequestWriteError } from './bitbucketPullRequestWriteErrors.js';
import type { BitbucketPullRequestWriteLedger } from './bitbucketPullRequestWriteLedger.js';
import { BitbucketPullRequestWriter } from './bitbucketPullRequestWrites.js';
import { BitbucketServerPullRequestWriteError } from './bitbucketServerPullRequestWriteErrors.js';
import { BitbucketServerPullRequestWriter } from './bitbucketServerPullRequestWrites.js';
import type { GitHubIssueFieldApi } from './github/issueFields.js';
import type { GitHubProjectApi } from './github/issueProjects.js';
import type { JiraIssueEtagResponse } from './jiraIssueByKey.js';
import { requestJiraIssueByKey, requestJiraIssuesEtagFields } from './jiraIssueByKey.js';
import { JiraIssueWriteError } from './jiraIssueWriteErrors.js';
import { JiraIssueWriter } from './jiraIssueWrites.js';
import type { LinearIssueEtagNode } from './linearIssuesEtag.js';
import { requestLinearIssuesEtagFields } from './linearIssuesEtag.js';
import type { PagingMode } from './metadata.js';
import { providersMetadata } from './metadata.js';
import type {
	GetIssueFn,
	GetIssuesForReposFn,
	GetIssuesOptions,
	GetPullRequestsForReposFn,
	GetPullRequestsForUserFn,
	GetPullRequestsForUserOptions,
	GetPullRequestsOptions,
	GetReposOptions,
	IssueFilter,
	IssueSorting,
	JiraIssuePage,
	PageInfo,
	PagingInput,
	ProviderAccount,
	ProviderApiCollectionResult,
	ProviderApiPagedResult,
	ProviderAsanaIssueSearchInput,
	ProviderAsanaIssueSearchPage,
	ProviderAsanaProject,
	ProviderAsanaWorkspace,
	ProviderAzureProject,
	ProviderAzureResource,
	ProviderBitbucketResource,
	ProviderGitHubOrganization,
	ProviderGitLabGroup,
	ProviderHierarchyResult,
	ProviderInfo,
	ProviderIssue,
	ProviderJiraProject,
	ProviderJiraResource,
	ProviderJiraServerProject,
	ProviderLinearOrganization,
	ProviderLinearProject,
	ProviderLinearTeam,
	ProviderOrganization,
	ProviderPullRequest,
	ProviderRepoInput,
	ProviderReposInput,
	ProviderRepository,
	ProviderRequestFunction,
	ProviderRequestOptions,
	Providers,
	PullRequestFilter,
} from './models.js';
import { isRepoIdsInput } from './models.js';
import { createProviderApiRequest } from './providerApiClient.js';
import {
	getProviderGraphQLErrors,
	isAzureProviderId,
	isProviderIssueNotFoundError,
	throwProviderError,
} from './providerErrors.js';
import { getTrelloAuthHeaders, trelloBaseUrl } from './trelloApi.js';
import {
	collectProviderPagedResult,
	mergeCollectionMetadata,
	parsePageCursor,
	providerFanOutConcurrency,
	toPageCursor,
} from './utils/providerPaging.js';
import { sameIdentifier } from './utils/writeInputs.js';

// GitHub and GitLab `getRepo` report a missing repository with exactly this message, and append any errors the reply
// carried. Anchoring to that shape (rather than a loose `not found` substring) keeps the message checks from
// misclassifying unrelated GraphQL/transport failures as a confident negative.
const repoNotFoundMessage = /^Repository .+ not found$/i;
// By `name` rather than `instanceof`: each SDK entry point is a self-contained bundle in each of its formats, so the
// class this module could import need not be the one that threw.
function isGraphQLErrors(ex: unknown): ex is GraphQLErrors {
	return ex instanceof Error && ex.name === 'GraphQLErrors';
}

// `handleProviderError` classifies not-found by HTTP status (404/410/422), which only works for the
// REST `getRepo` clients (Bitbucket, Bitbucket Server, Azure DevOps). GitHub and GitLab `getRepo` are
// GraphQL: a missing repo comes back as HTTP 200 with a null node, and the SDK throws a `GraphQLErrors`
// with no `response.status`, so it would otherwise fall through to the generic error bucket. This
// detects the SDK's not-found shape so `getRepo` can rethrow it as `RequestNotFoundError`, keeping the
// facade's by-type mapping intact.
function isGraphQLRepoNotFoundError(ex: unknown): boolean {
	if (!isGraphQLErrors(ex)) return false;

	// The SDK reports a null node the same way whatever the cause, so a `FORBIDDEN` or `RATE_LIMITED` error, or a
	// query GitLab rejected, also surfaces as a miss. Trust the structured error type when entries are present (only
	// GitHub's `NOT_FOUND` is a real not-found; GitLab's errors carry no type, so they never are), and fall back to the
	// repo-specific message only when there are no entries to disambiguate (a bare null node).
	const errors = ex.graphQLErrors;
	// Scope NOT_FOUND to the `repository` field itself: `getRepo`'s query also selects `repository.parent`, and a
	// NOT_FOUND there says nothing about the repository. Tolerate a missing `path` so we degrade to the current
	// behavior if the SDK stops populating it, rather than silently regressing to `error`.
	if (errors?.length) {
		return errors.some(
			(e: GraphQLError) => e.type === 'NOT_FOUND' && (e.path == null || e.path.at(-1) === 'repository'),
		);
	}
	return repoNotFoundMessage.test(ex.message);
}

// provider-apis' GitLab `getIssue` throws a plain Error with exactly this message for a null issue (and
// `repoNotFoundMessage`'s for a null project). Unlike `getRepo`, it ignores the reply's `errors`, so a reply carrying
// only errors throws the same messages; neither proves a miss on its own.
const gitLabIssueNotFoundMessage = /^Issue .+ not found$/i;

// The `typeKey`s Azure DevOps itself uses for "this pull request/repository/project does not exist". A 404 can
// also come from a wrong path (e.g. an Azure DevOps Server virtual directory or collection misconfigured), which
// answers with an HTML error page instead of this shape, so the body must be checked, not just the status.
const azurePullRequestNotFoundTypeKeys = new Set([
	'GitPullRequestNotFoundException',
	'GitRepositoryNotFoundException',
	'ProjectDoesNotExistWithNameException',
]);

// The same for a work item. Azure answers a missing work item with TF401232, "Work item N does not exist, or you
// do not have permissions to read it" — one type for both, so absent here means "not visible to this connection",
// as it does for every other batch read.
const azureWorkItemNotFoundTypeKeys = new Set([
	'WorkItemUnauthorizedAccessException',
	'ProjectDoesNotExistWithNameException',
]);

function isAzureNotFoundResponse(ex: unknown, typeKeys: ReadonlySet<string>): boolean {
	const response = (ex as { response?: { status?: unknown; body?: unknown } } | undefined)?.response;
	if (response?.status !== 404 || response.body == null || typeof response.body !== 'object') return false;

	const typeKey = (response.body as { typeKey?: unknown }).typeKey;
	return typeof typeKey === 'string' && typeKeys.has(typeKey);
}

/** The credential provider-apis sends Azure DevOps: a PAT as Basic (encoded here, as it does), anything else as a bearer. */
function azureAuthorization(token: string, isPAT: boolean | undefined): string {
	return isPAT ? `Basic ${base64(`:${token}`)}` : `Bearer ${token}`;
}

// SEE: learn.microsoft.com REST "API and TFS version mapping": Server 2019 = 5.0, 2020 = 6.0, 2022 = 7.0, TFS 2018 = 4.x.
function toAzureServerApiVersion(negotiated: string | undefined): string | undefined {
	const major = Number(/^(\d+)\.\d+/.exec(negotiated ?? '')?.[1]);
	return major >= 5 ? `${Math.min(major, 7)}.0` : undefined;
}

const azureDevOpsBaseUrl = 'https://dev.azure.com';

/** The most group descriptors one identity batch read resolves. */
const azureIdentityBatchSize = 100;
/** Azure DevOps Services serves the identity APIs from its own host, below the organization like the main one. */
const azureDevOpsIdentityBaseUrl = 'https://vssps.dev.azure.com';
/**
 * Jira computes an issue's available transitions per issue, from the workflow and the reader's permissions, so a
 * list read at a page size of 100 pays for 100 of those in both server work and response payload. Nothing in this
 * package reads `statusTransitions` off a list — only the singular `getIssue` path exposes them, and it always
 * expands them — so every list read opts out. Revisit the day a list row offers a status change straight off it.
 */
const jiraListIncludeTransitions = false;

type TrelloMemberResponse = {
	id: string;
	username?: string | null;
	fullName?: string | null;
	avatarHash?: string | null;
	avatarUrl?: string | null;
};

type TrelloCardResponse = {
	id: string;
	idShort: number;
	name: string;
	url: string;
	dateLastActivity: string;
	idList?: string | null;
	badges?: {
		comments?: number | null;
		votes?: number | null;
	};
	members?: TrelloMemberResponse[];
	labels?: Array<{ color: string | null; id: string; name: string }>;
};

function getTrelloMemberAvatarUrl(member: TrelloMemberResponse): string | null {
	if (member.avatarUrl != null) return member.avatarUrl;
	if (member.avatarHash == null) return null;

	return `https://trello-members.s3.amazonaws.com/${member.id}/${member.avatarHash}/50.png`;
}

function fromTrelloCard(
	card: TrelloCardResponse,
	trelloBoardListsById: Record<string, { name: string }>,
): ProviderIssue {
	const createdDate = new Date(1000 * parseInt(card.id.substring(0, 8), 16));
	const list = card.idList != null ? trelloBoardListsById[card.idList] : undefined;

	const result: ProviderIssue = {
		id: card.id,
		commentCount: card.badges?.comments ?? null,
		number: String(card.idShort),
		title: card.name,
		url: card.url,
		closedDate: null,
		createdDate: new Date(createdDate.toISOString()),
		author: null,
		updatedDate: new Date(card.dateLastActivity),
		assignees: (card.members ?? []).map(member => ({
			id: member.id,
			username: member.username ?? null,
			name: member.fullName ?? null,
			email: null,
			avatarUrl: getTrelloMemberAvatarUrl(member),
			url: null,
		})),
		description: null,
		state: list != null ? { id: card.idList!, name: list.name, color: null } : null,
		type: null,
		repository: null,
		upvoteCount: card.badges?.votes ?? null,
		labels: (card.labels ?? []).map(label => ({
			color: label.color,
			description: null,
			id: label.id,
			name: label.name,
		})),
	};
	return copyReadProvenance(result, card);
}

/**
 * One Jira search page as the drains read it: `nextCursor` is the raw provider cursor (Jira offset / nextPageToken)
 * fed back verbatim as `options.cursor`, and `metadata` is the SDK's, kept only when it reported something and with its `skippedItems` checked, since the
 * drains read nothing else of a page's failures.
 */
function toJiraIssuePage(
	result:
		| {
				data: ProviderIssue[];
				pageInfo?: { hasNextPage: boolean; endCursor?: string | null };
				metadata?: CollectionMetadata;
		  }
		| undefined,
): JiraIssuePage {
	if (result == null) return undefined;

	return {
		data: result.data,
		hasMore: result.pageInfo?.hasNextPage ?? false,
		nextCursor: result.pageInfo?.endCursor ?? undefined,
		...(result.metadata != null ? { metadata: withValidSkippedItems(result.metadata) } : {}),
	};
}

function createAzureProviderInfo(
	id: GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer,
	azure: AzureDevOps,
): ProviderInfo {
	return {
		...providersMetadata[id],
		provider: azure,
		getRepoOfProjectFn: azure.getRepo.bind(azure),
		getCurrentUserFn: azure.getCurrentUser.bind(azure),
		getCurrentUserForInstanceFn: azure.getCurrentUserForInstance.bind(azure),
		getAzureResourcesForUserFn:
			id === GitCloudHostIntegrationId.AzureDevOps
				? azure.getOrgsForUser.bind(azure)
				: azure.getCollectionsForUser.bind(azure),
		getAzureProjectsForResourceFn: azure.getAzureProjects.bind(azure),
		getPullRequestsForReposFn: azure.getPullRequestsForRepos.bind(azure) as GetPullRequestsForReposFn,
		getPullRequestsForRepoFn: azure.getPullRequestsForRepo.bind(azure),
		getPullRequestForRepoFn: azure.getPullRequestForRepo.bind(azure),
		getPullRequestsForAzureProjectsFn: azure.getPullRequestsForProjects.bind(azure),
		getPullRequestsForAzureProjectFn: azure.getPullRequestsForProject.bind(azure),
		getIssuesForAzureProjectFn: azure.getIssuesForAzureProject.bind(azure),
		getReposForAzureProjectFn: azure.getReposForAzureProject.bind(azure),
		mergePullRequestFn: azure.mergePullRequest.bind(azure),
	};
}

/**
 * An Azure DevOps work item as {@link ProvidersApi.classifyAzureIssueStates} reads and classifies it: its type and
 * its state, whose `category` the classification replaces.
 */
interface AzureClassifiableIssue {
	readonly type?: string | null;
	state?: { readonly name: string; readonly category?: IssueProviderState['category'] } | null;
}

type AzureWorkItemStatesSnapshot = {
	selection: AzureWorkItemTypeStates;
	types: ReadonlyMap<string, Awaited<ReturnType<AzureWorkItemStatesCache['getStates']>> | undefined>;
};

/** One page of an Asana task read, by project or by the current user's workspace. */
export interface AsanaTaskPageOptions {
	cursor?: string;
	/** Omitted reads incomplete tasks. */
	states?: GitIssueState[];
	/** See {@link GetIssuesOptions.sort}. Asana can order by nothing, so any sort is refused by the SDK. */
	sort?: IssueSorting;
}

export type BitbucketServerWriteConnection = {
	session: ProviderAuthenticationSession;
	installationUrl: string;
	getIgnoreSSLErrors: () => boolean | 'force';
	isAccessEnabled: () => boolean;
	isSessionCurrent: TrackedSession;
};

export type AzureServerWriteConnection = {
	session: ProviderAuthenticationSession;
	route: { collectionBaseUrl: string; collectionUrl: string; collection: string };
	ignoreSSLErrors: boolean | 'force';
	isSessionCurrent: TrackedSession;
};

export class ProvidersApi implements Disposable {
	private readonly providers: Providers;
	private readonly request: ProviderRequestFunction;
	private readonly github: GitHub;
	readonly githubRelationships: Pick<
		GitHub,
		| 'getIssueRelationships'
		| 'writeIssueRelationship'
		| 'getIssueLinks'
		| 'writeIssueLink'
		| 'getClosingReferences'
		| 'writeClosingReference'
		| 'getLinkedBranches'
		| 'prepareLinkedBranch'
		| 'writeLinkedBranch'
		| 'getIssueParticipants'
		| 'getIssueActivity'
		| 'getIssueComments'
		| 'getIssueComment'
		| 'prepareIssueComment'
		| 'writeIssueComment'
		| 'getIssueArtifacts'
		| 'getIssueArtifact'
		| 'prepareIssueArtifact'
		| 'writeIssueArtifact'
		| 'getIssueReactions'
		| 'prepareIssueReaction'
		| 'writeIssueReaction'
		| 'getIssueNotifications'
		| 'prepareIssueNotification'
		| 'writeIssueNotification'
		| 'getIssueCommentModeration'
		| 'prepareIssueCommentModeration'
		| 'writeIssueCommentModeration'
		| 'getIssueConversation'
		| 'prepareIssueConversation'
		| 'writeIssueConversation'
		| 'getIssueTransfer'
		| 'prepareIssueTransfer'
		| 'writeIssueTransfer'
		| 'resolveTransferredIssue'
		| 'getIssueSubscription'
		| 'prepareIssueSubscription'
		| 'writeIssueSubscription'
	>;
	private azureRestApi: AzureDevOps;
	private azureServerDiscoveryApi: AzureDevOps;
	private readonly disposable: Disposable | undefined;
	constructor(
		private readonly authenticationService: IntegrationAuthenticationService,
		private readonly azureWorkItemTypeStates = new AzureWorkItemStatesCache(),
		private readonly azureWorkItemDescriptions = new AzureWorkItemDescriptionsCache(),
	) {
		const http = authenticationService.ctx.http;
		this.request = createProviderApiRequest(http, http.userAgent);
		const providerApis = makeProviderAPIs({ request: this.request });
		this.github = providerApis.github;
		const mutationOptions = (options: GitHubIssueRelationshipOptions) =>
			http.fetchMutation == null ? options : { ...options, requestMutation: this.request };
		this.githubRelationships = {
			getIssueRelationships: (input, options) => providerApis.github.getIssueRelationships(input, options),
			writeIssueRelationship: (input, options) =>
				providerApis.github.writeIssueRelationship(input, mutationOptions(options)),
			getIssueLinks: (input, options) => providerApis.github.getIssueLinks(input, options),
			writeIssueLink: (input, options) => providerApis.github.writeIssueLink(input, mutationOptions(options)),
			getClosingReferences: (input, options) => providerApis.github.getClosingReferences(input, options),
			writeClosingReference: (input, options) =>
				providerApis.github.writeClosingReference(input, mutationOptions(options)),
			getLinkedBranches: (input, options) => providerApis.github.getLinkedBranches(input, options),
			prepareLinkedBranch: (input, options) => providerApis.github.prepareLinkedBranch(input, options),
			writeLinkedBranch: (input, options) =>
				providerApis.github.writeLinkedBranch(input, mutationOptions(options)),
			getIssueParticipants: (input, options) => providerApis.github.getIssueParticipants(input, options),
			getIssueActivity: (input, options) => providerApis.github.getIssueActivity(input, options),
			getIssueComments: (input, options) => providerApis.github.getIssueComments(input, options),
			getIssueComment: (input, options) => providerApis.github.getIssueComment(input, options),
			prepareIssueComment: (input, options) => providerApis.github.prepareIssueComment(input, options),
			writeIssueComment: (input, options) =>
				providerApis.github.writeIssueComment(input, mutationOptions(options)),
			getIssueArtifacts: (input, options) => providerApis.github.getIssueArtifacts(input, options),
			getIssueArtifact: (input, options) => providerApis.github.getIssueArtifact(input, options),
			prepareIssueArtifact: (input, options) => providerApis.github.prepareIssueArtifact(input, options),
			writeIssueArtifact: (input, options) =>
				providerApis.github.writeIssueArtifact(input, mutationOptions(options)),
			getIssueReactions: (input, options) => providerApis.github.getIssueReactions(input, options),
			prepareIssueReaction: (input, options) => providerApis.github.prepareIssueReaction(input, options),
			writeIssueReaction: (input, options) =>
				providerApis.github.writeIssueReaction(input, mutationOptions(options)),
			getIssueNotifications: (input, options) => providerApis.github.getIssueNotifications(input, options),
			prepareIssueNotification: (input, options) => providerApis.github.prepareIssueNotification(input, options),
			writeIssueNotification: (input, options) =>
				providerApis.github.writeIssueNotification(input, mutationOptions(options)),
			getIssueCommentModeration: (input, options) =>
				providerApis.github.getIssueCommentModeration(input, options),
			prepareIssueCommentModeration: (input, options) =>
				providerApis.github.prepareIssueCommentModeration(input, options),
			writeIssueCommentModeration: (input, options) =>
				providerApis.github.writeIssueCommentModeration(input, mutationOptions(options)),
			getIssueConversation: (input, options) => providerApis.github.getIssueConversation(input, options),
			prepareIssueConversation: (input, options) => providerApis.github.prepareIssueConversation(input, options),
			writeIssueConversation: (input, options) =>
				providerApis.github.writeIssueConversation(input, mutationOptions(options)),
			getIssueTransfer: (input, options) => providerApis.github.getIssueTransfer(input, options),
			prepareIssueTransfer: (input, options) => providerApis.github.prepareIssueTransfer(input, options),
			writeIssueTransfer: (input, options) =>
				providerApis.github.writeIssueTransfer(input, mutationOptions(options)),
			resolveTransferredIssue: (input, options) => providerApis.github.resolveTransferredIssue(input, options),
			getIssueSubscription: (input, options) => providerApis.github.getIssueSubscription(input, options),
			prepareIssueSubscription: (input, options) => providerApis.github.prepareIssueSubscription(input, options),
			writeIssueSubscription: (input, options) =>
				providerApis.github.writeIssueSubscription(input, mutationOptions(options)),
		};
		this.azureRestApi = providerApis.azureDevOps;
		this.azureServerDiscoveryApi = this.createAzureServerDiscoveryApi();
		this.providers = {
			[GitCloudHostIntegrationId.GitHub]: {
				...providersMetadata[GitCloudHostIntegrationId.GitHub],
				provider: providerApis.github,
				getRepoFn: providerApis.github.getRepo.bind(providerApis.github),
				getCurrentUserFn: providerApis.github.getCurrentUser.bind(providerApis.github),
				getPullRequestsForReposFn: providerApis.github.getPullRequestsForRepos.bind(
					providerApis.github,
				) as GetPullRequestsForReposFn,
				getPullRequestsForUserFn: providerApis.github.getPullRequestsAssociatedWithUser.bind(
					providerApis.github,
				) as GetPullRequestsForUserFn,
				getIssuesForReposFn: providerApis.github.getIssuesForRepos.bind(
					providerApis.github,
				) as GetIssuesForReposFn,
				getOrgsForCurrentUserFn: providerApis.github.getOrgsForCurrentUser.bind(providerApis.github),
				getReposForOrgFn: providerApis.github.getReposForOrg.bind(providerApis.github),
				getReposForCurrentUserFn: providerApis.github.getReposForCurrentUser.bind(providerApis.github),
			},
			[GitSelfManagedHostIntegrationId.CloudGitHubEnterprise]: {
				...providersMetadata[GitSelfManagedHostIntegrationId.CloudGitHubEnterprise],
				provider: providerApis.github,
				getRepoFn: providerApis.github.getRepo.bind(providerApis.github),
				getCurrentUserFn: providerApis.github.getCurrentUser.bind(providerApis.github),
				getPullRequestsForReposFn: providerApis.github.getPullRequestsForRepos.bind(
					providerApis.github,
				) as GetPullRequestsForReposFn,
				getPullRequestsForUserFn: providerApis.github.getPullRequestsAssociatedWithUser.bind(
					providerApis.github,
				) as GetPullRequestsForUserFn,
				getIssuesForReposFn: providerApis.github.getIssuesForRepos.bind(
					providerApis.github,
				) as GetIssuesForReposFn,
				getOrgsForCurrentUserFn: providerApis.github.getOrgsForCurrentUser.bind(providerApis.github),
				getReposForOrgFn: providerApis.github.getReposForOrg.bind(providerApis.github),
				getReposForCurrentUserFn: providerApis.github.getReposForCurrentUser.bind(providerApis.github),
			},
			[GitCloudHostIntegrationId.GitLab]: {
				...providersMetadata[GitCloudHostIntegrationId.GitLab],
				provider: providerApis.gitlab,
				getRepoFn: providerApis.gitlab.getRepo.bind(providerApis.gitlab),
				getCurrentUserFn: providerApis.gitlab.getCurrentUser.bind(providerApis.gitlab),
				getPullRequestsForReposFn: providerApis.gitlab.getPullRequestsForRepos.bind(
					providerApis.gitlab,
				) as GetPullRequestsForReposFn,
				getPullRequestsForRepoFn: providerApis.gitlab.getPullRequestsForRepo.bind(providerApis.gitlab),
				getPullRequestForRepoFn: providerApis.gitlab.getPullRequestForRepo.bind(providerApis.gitlab),
				getPullRequestsForUserFn: providerApis.gitlab.getPullRequestsAssociatedWithUser.bind(
					providerApis.gitlab,
				) as GetPullRequestsForUserFn,
				getGitLabPullRequestsForUserAssociationFn: providerApis.gitlab.getPullRequestsForUser.bind(
					providerApis.gitlab,
				),
				getIssueFn: providerApis.gitlab.getIssue.bind(providerApis.gitlab) as GetIssueFn,
				getIssuesForReposFn: providerApis.gitlab.getIssuesForRepos.bind(
					providerApis.gitlab,
				) as GetIssuesForReposFn,
				getIssuesForRepoFn: providerApis.gitlab.getIssuesForRepo.bind(providerApis.gitlab),
				getIssuesForCurrentUserFn: providerApis.gitlab.getIssuesForCurrentUser.bind(providerApis.gitlab),
				mergePullRequestFn: providerApis.gitlab.mergePullRequest.bind(providerApis.gitlab),
				getGroupsForCurrentUserFn: providerApis.gitlab.getGroupsForCurrentUser.bind(providerApis.gitlab),
				getReposForCurrentUserFn: providerApis.gitlab.getReposForCurrentUser.bind(providerApis.gitlab),
			},
			[GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted]: {
				...providersMetadata[GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted],
				provider: providerApis.gitlab,
				getRepoFn: providerApis.gitlab.getRepo.bind(providerApis.gitlab),
				getCurrentUserFn: providerApis.gitlab.getCurrentUser.bind(providerApis.gitlab),
				getPullRequestsForReposFn: providerApis.gitlab.getPullRequestsForRepos.bind(
					providerApis.gitlab,
				) as GetPullRequestsForReposFn,
				getPullRequestsForRepoFn: providerApis.gitlab.getPullRequestsForRepo.bind(providerApis.gitlab),
				getPullRequestForRepoFn: providerApis.gitlab.getPullRequestForRepo.bind(providerApis.gitlab),
				getPullRequestsForUserFn: providerApis.gitlab.getPullRequestsAssociatedWithUser.bind(
					providerApis.gitlab,
				) as GetPullRequestsForUserFn,
				getGitLabPullRequestsForUserAssociationFn: providerApis.gitlab.getPullRequestsForUser.bind(
					providerApis.gitlab,
				),
				getIssueFn: providerApis.gitlab.getIssue.bind(providerApis.gitlab) as GetIssueFn,
				getIssuesForReposFn: providerApis.gitlab.getIssuesForRepos.bind(
					providerApis.gitlab,
				) as GetIssuesForReposFn,
				getIssuesForRepoFn: providerApis.gitlab.getIssuesForRepo.bind(providerApis.gitlab),
				getIssuesForCurrentUserFn: providerApis.gitlab.getIssuesForCurrentUser.bind(providerApis.gitlab),
				mergePullRequestFn: providerApis.gitlab.mergePullRequest.bind(providerApis.gitlab),
				getGroupsForCurrentUserFn: providerApis.gitlab.getGroupsForCurrentUser.bind(providerApis.gitlab),
				getReposForCurrentUserFn: providerApis.gitlab.getReposForCurrentUser.bind(providerApis.gitlab),
			},
			[GitCloudHostIntegrationId.Bitbucket]: {
				...providersMetadata[GitCloudHostIntegrationId.Bitbucket],
				provider: providerApis.bitbucket,
				getRepoFn: providerApis.bitbucket.getRepo.bind(providerApis.bitbucket),
				getCurrentUserFn: providerApis.bitbucket.getCurrentUser.bind(providerApis.bitbucket),
				getBitbucketResourcesForCurrentUserFn: providerApis.bitbucket.getWorkspacesForCurrentUser.bind(
					providerApis.bitbucket,
				),
				getBitbucketPullRequestsAuthoredByUserForWorkspaceFn:
					providerApis.bitbucket.getPullRequestsForUserAndWorkspace.bind(providerApis.bitbucket),
				getPullRequestsForReposFn: providerApis.bitbucket.getPullRequestsForRepos.bind(
					providerApis.bitbucket,
				) as GetPullRequestsForReposFn,
				getPullRequestsForRepoFn: providerApis.bitbucket.getPullRequestsForRepo.bind(providerApis.bitbucket),
				mergePullRequestFn: providerApis.bitbucket.mergePullRequest.bind(providerApis.bitbucket),
				getReposForWorkspaceFn: providerApis.bitbucket.getReposForWorkspace.bind(providerApis.bitbucket),
			},
			[GitSelfManagedHostIntegrationId.BitbucketServer]: {
				...providersMetadata[GitSelfManagedHostIntegrationId.BitbucketServer],
				provider: providerApis.bitbucketServer,
				getRepoFn: providerApis.bitbucketServer.getRepo.bind(providerApis.bitbucketServer),
				getCurrentUserFn: providerApis.bitbucketServer.getCurrentUser.bind(providerApis.bitbucketServer),
				getBitbucketServerPullRequestsForCurrentUserFn:
					providerApis.bitbucketServer.getPullRequestsForCurrentUser.bind(providerApis.bitbucketServer),
				getPullRequestsForReposFn: providerApis.bitbucketServer.getPullRequestsForRepos.bind(
					providerApis.bitbucketServer,
				) as GetPullRequestsForReposFn,
				getPullRequestsForRepoFn: providerApis.bitbucketServer.getPullRequestsForRepo.bind(
					providerApis.bitbucketServer,
				),
				mergePullRequestFn: providerApis.bitbucketServer.mergePullRequest.bind(providerApis.bitbucketServer),
			},
			[GitCloudHostIntegrationId.AzureDevOps]: createAzureProviderInfo(
				GitCloudHostIntegrationId.AzureDevOps,
				providerApis.azureDevOps,
			),
			[GitSelfManagedHostIntegrationId.AzureDevOpsServer]: createAzureProviderInfo(
				GitSelfManagedHostIntegrationId.AzureDevOpsServer,
				providerApis.azureDevOps,
			),
			[IssuesCloudHostIntegrationId.Jira]: {
				...providersMetadata[IssuesCloudHostIntegrationId.Jira],
				provider: providerApis.jira,
				getCurrentUserForResourceFn: providerApis.jira.getCurrentUserForResource.bind(providerApis.jira),
				getJiraResourcesForCurrentUserFn: providerApis.jira.getJiraResourcesForCurrentUser.bind(
					providerApis.jira,
				),
				getJiraProjectsForResourcesFn: providerApis.jira.getJiraProjectsForResources.bind(providerApis.jira),
				getJiraProjectsForResourceFn: providerApis.jira.getJiraProjectsForResource.bind(providerApis.jira),
				getIssueFn: providerApis.jira.getIssue.bind(providerApis.jira) as GetIssueFn,
				getIssuesForProjectFn: providerApis.jira.getIssuesForProject.bind(providerApis.jira),
				getIssuesForProjectsFn: providerApis.jira.getIssuesForProjects.bind(providerApis.jira),
				getIssuesForResourceForCurrentUserFn: providerApis.jira.getIssuesForResourceForCurrentUser.bind(
					providerApis.jira,
				),
			},
			[IssuesSelfManagedHostIntegrationId.JiraServer]: {
				...providersMetadata[IssuesSelfManagedHostIntegrationId.JiraServer],
				provider: providerApis.jiraServer,
				getJiraServerCurrentUserFn: providerApis.jiraServer.getCurrentUser.bind(providerApis.jiraServer),
				getJiraServerProjectsFn: providerApis.jiraServer.getJiraProjects.bind(providerApis.jiraServer),
				getJiraServerIssuesForProjectFn: providerApis.jiraServer.getIssuesForProject.bind(
					providerApis.jiraServer,
				),
				getJiraServerIssuesForProjectsFn: providerApis.jiraServer.getIssuesForProjects.bind(
					providerApis.jiraServer,
				),
				getJiraServerIssueFn: providerApis.jiraServer.getIssue.bind(providerApis.jiraServer),
				getJiraServerIssuesForCurrentUserFn: providerApis.jiraServer.getIssuesForResourceForCurrentUser.bind(
					providerApis.jiraServer,
				),
			},
			[IssuesCloudHostIntegrationId.Linear]: {
				...providersMetadata[IssuesCloudHostIntegrationId.Linear],
				provider: providerApis.linear,
				getIssueFn: providerApis.linear.getIssue.bind(providerApis.linear),
				getIssuesForCurrentUserFn: providerApis.linear.getIssuesForCurrentUser.bind(providerApis.linear),
				getLinearOrganizationFn: providerApis.linear.getLinearOrganization.bind(providerApis.linear),
				getLinearTeamsForCurrentUserFn: providerApis.linear.getTeamsForCurrentUser.bind(providerApis.linear),
				getLinearIssuesFn: providerApis.linear.getIssues.bind(providerApis.linear),
				getLinearProjectsFn: providerApis.linear.getProjects.bind(providerApis.linear),
				getLinearCurrentUserFn: providerApis.linear.getCurrentUser.bind(providerApis.linear),
			},
			[IssuesCloudHostIntegrationId.Trello]: {
				...providersMetadata[IssuesCloudHostIntegrationId.Trello],
				provider: providerApis.trello,
				getTrelloCurrentUserFn: providerApis.trello.getCurrentUser.bind(providerApis.trello),
				getTrelloBoardsForCurrentUserFn: providerApis.trello.getBoardsForCurrentUser.bind(providerApis.trello),
				getTrelloListsForBoardFn: providerApis.trello.getListsForTrelloBoard.bind(providerApis.trello),
				getTrelloAccountForIdFn: providerApis.trello.getAccountForId.bind(providerApis.trello),
				getTrelloIssuesForBoardFn: providerApis.trello.getIssuesForBoard.bind(providerApis.trello),
				getTrelloLabelsForBoardFn: providerApis.trello.getLabelsForBoard.bind(providerApis.trello),
			},
			[IssuesCloudHostIntegrationId.Asana]: {
				...providersMetadata[IssuesCloudHostIntegrationId.Asana],
				provider: providerApis.asana,
				getAsanaCurrentUserFn: providerApis.asana.getCurrentUser.bind(providerApis.asana),
				getAsanaWorkspacesForCurrentUserFn: providerApis.asana.getWorkspacesForCurrentUser.bind(
					providerApis.asana,
				),
				getAsanaProjectsForWorkspaceFn: providerApis.asana.getProjectsForWorkspace.bind(providerApis.asana),
				getAsanaIssueFn: providerApis.asana.getIssue.bind(providerApis.asana),
				searchAsanaIssuesForWorkspaceFn: providerApis.asana.searchIssuesForWorkspace.bind(providerApis.asana),
				getAsanaIssuesForProjectFn: providerApis.asana.getIssuesForProject.bind(providerApis.asana),
				getAsanaIssuesForCurrentUserFn: providerApis.asana.getIssuesForCurrentUser.bind(providerApis.asana),
			},
		};
		this.disposable = authenticationService.ctx.config?.onDidChange(e => {
			if (!e.httpProxy) return;

			this.azureWorkItemTypeStates.clear();
			this.azureWorkItemDescriptions.clear();
			this.azureRestApi = new AzureDevOps({ request: this.request });
			this.azureServerDiscoveryApi = this.createAzureServerDiscoveryApi();
			this.providers[GitCloudHostIntegrationId.AzureDevOps] = createAzureProviderInfo(
				GitCloudHostIntegrationId.AzureDevOps,
				this.azureRestApi,
			);
			this.providers[GitSelfManagedHostIntegrationId.AzureDevOpsServer] = createAzureProviderInfo(
				GitSelfManagedHostIntegrationId.AzureDevOpsServer,
				this.azureRestApi,
			);
		});
	}

	dispose(): void {
		this.disposable?.dispose();
	}

	async getIssueClonePrefill(
		input: GitHubGetIssueClonePrefillInput,
		expectedLogin: string,
		options: GitHubIssueRelationshipOptions,
	): Promise<GitHubIssueClonePrefillResult> {
		const result = await this.github.getIssueClonePrefill(
			{ source: input.source, destination: input.destination },
			options,
		);
		if (!result.ok) return result;

		const { source, destination, viewer } = result;
		const sameRepository =
			source.owner.toLowerCase() === destination.owner.toLowerCase() &&
			source.repo.toLowerCase() === destination.repo.toLowerCase();
		if (
			sameRepository !== (source.repositoryId === destination.repositoryId) ||
			source.owner.toLowerCase() !== input.source.owner.toLowerCase() ||
			source.repo.toLowerCase() !== input.source.repo.toLowerCase() ||
			source.url !== `https://github.com/${source.owner}/${source.repo}/issues/${source.number}`
		) {
			return { ok: false, reason: 'conflict' };
		}

		if (!viewer.id || viewer.login?.toLowerCase() !== expectedLogin.toLowerCase()) {
			return { ok: false, reason: 'no-connection' };
		}

		return result;
	}

	async getGitHubIssueAssignableUsers(
		token: string,
		options: Pick<GitHubIssueAssignableUsersOptions, 'owner' | 'repo' | 'query' | 'cursor' | 'limit'>,
	): Promise<{ repositoryNodeId: string; users: GitHubIssueAssignee[]; nextCursor?: string }> {
		const page = await this.github.getAssignableUsersForRepo(
			{
				repo: { namespace: options.owner, name: options.repo },
				query: options.query,
				cursor: options.cursor,
				maxPageSize: options.limit,
			},
			{ token: token },
		);
		const users = page.data.map(account => {
			if (!account.username || !account.graphQLId) throw new Error('Missing GitHub account identity');

			return { login: account.username, nodeId: account.graphQLId };
		});
		return {
			repositoryNodeId: page.repository.id,
			users: users,
			...(page.pageInfo.hasNextPage && page.pageInfo.endCursor && { nextCursor: page.pageInfo.endCursor }),
		};
	}

	async getGitHubIssueChoices(
		kind: 'labels' | 'milestones',
		token: string,
		options: { owner: string; repo: string; cursor?: string },
	): Promise<{ ids: string[]; nextCursor?: string }> {
		const github = new GitHub({
			request: async <T>(init: ProviderRequestOptions) => {
				const response = await this.request<T>(init);
				const errors = getProviderGraphQLErrors(response.body);
				if (errors.length) {
					throw Object.assign(new Error('Cannot read GitHub issue choices'), { graphQLErrors: errors });
				}

				const body = response.body as {
					data?: { repository?: { [key: string]: { nodes?: unknown; pageInfo?: unknown } } };
				};
				const choices = body?.data?.repository?.[kind];
				if (!Array.isArray(choices?.nodes) || choices.pageInfo == null) {
					throw new Error('Incomplete GitHub issue choices page');
				}

				return response;
			},
		});
		const input = { repo: { namespace: options.owner, name: options.repo }, cursor: options.cursor };
		const page =
			kind === 'labels'
				? await github.getLabelsForRepo(input, { token: token })
				: await github.getMilestonesForRepo(input, { token: token });
		const ids = page.data.map(choice => {
			if (!choice.graphQLId) throw new Error('Missing GitHub choice identity');

			return choice.graphQLId;
		});
		const { hasNextPage, endCursor } = page.pageInfo;
		if (
			typeof hasNextPage !== 'boolean' ||
			(hasNextPage &&
				(typeof endCursor !== 'string' || !endCursor.trim() || endCursor === options.cursor || !ids.length))
		) {
			throw new Error('Invalid GitHub issue choices page');
		}

		return { ids: ids, ...(hasNextPage && endCursor && { nextCursor: endCursor }) };
	}

	getGitHubIssueFieldApi(token: string, beforeDispatch: () => boolean): GitHubIssueFieldApi {
		return {
			definitions: owner => this.github.getOrganizationIssueFields({ owner: owner }, { token: token }),
			values: target => this.github.getIssueFieldValues(target, { token: token }),
			write: (target, field, value) =>
				value === null
					? this.github.clearIssueFieldValue(
							{ ...target, fieldId: field.id },
							this.issueMutationOptions(token, beforeDispatch),
						)
					: this.github.setIssueFieldValue(
							{ ...target, field: field, value: value },
							this.issueMutationOptions(token, beforeDispatch),
						),
		};
	}
	getGitHubProjectApi(token: string, beforeDispatch: () => boolean): GitHubProjectApi {
		return {
			listGitHubProjects: input => this.github.listGitHubProjects(input, { token: token }),
			listGitHubIssueProjectItems: input => this.github.listGitHubIssueProjectItems(input, { token: token }),
			readGitHubProjectItemFields: input => this.github.readGitHubProjectItemFields(input, { token: token }),
			mutateGitHubProjectItemField: input =>
				this.github.mutateGitHubProjectItemField(input, this.issueMutationOptions(token, beforeDispatch)),
			readGitHubProjectItemStatus: input => this.github.readGitHubProjectItemStatus(input, { token: token }),
			mutateGitHubProjectItemStatus: input =>
				this.github.mutateGitHubProjectItemStatus(input, this.issueMutationOptions(token, beforeDispatch)),
			mutateGitHubProjectItem: input =>
				this.github.mutateGitHubProjectItem(input, this.issueMutationOptions(token, beforeDispatch)),
		};
	}

	readGitHubIssueStatus(
		token: string,
		input: { owner: string; repo: string; number: number },
	): Promise<GitHubIssueStatusContext> {
		return this.github.readGitHubIssueStatus(input, { token: token });
	}
	mutateGitHubIssueStatus(
		token: string,
		input: GitHubIssueStatusMutation,
		beforeDispatch: () => boolean,
	): Promise<GitHubIssueStatusSnapshot> {
		return this.github.mutateGitHubIssueStatus(input, this.issueMutationOptions(token, beforeDispatch));
	}
	getGitHubIssueTypes(token: string, repositoryGraphQLId: string): Promise<GitHubIssueTypeCatalog> {
		return this.github.getIssueTypesForRepo({ repositoryGraphQLId: repositoryGraphQLId }, { token: token });
	}

	async writeGitHubIssueType(
		token: string,
		issueGraphQLId: string,
		issueTypeGraphQLId: string | null,
		beforeDispatch: () => boolean,
	): Promise<void> {
		await this.github.setIssueType(
			{ issueGraphQLId: issueGraphQLId, issueTypeGraphQLId: issueTypeGraphQLId },
			this.issueMutationOptions(token, beforeDispatch),
		);
	}

	writeGitHubIssueMilestone(
		token: string,
		issue: GitHubIssueDelete,
		milestone: GitHubIssueMilestone | null,
		beforeDispatch: () => boolean,
	): Promise<void> {
		return this.github.setIssueMilestone(
			{
				issue: {
					id: issue.expectedNodeId,
					graphQLId: issue.expectedNodeId,
					number: String(issue.number),
					repository: { name: issue.repo, owner: { login: issue.owner } },
				},
				milestone: milestone === null ? null : { id: String(milestone.number), graphQLId: milestone.nodeId },
			},
			this.issueMutationOptions(token, beforeDispatch),
		);
	}

	private issueMutationOptions(token: string, beforeDispatch: () => boolean) {
		const requestMutation: ProviderRequestFunction = init => {
			if (!beforeDispatch()) throw new Error('GitHub issue selection expired');

			return this.request(init, 'mutation');
		};
		return { token: token, requestMutation: requestMutation };
	}

	writeGitHubIssueSelection(
		selection: 'assignees' | 'labels',
		token: string,
		action: 'add' | 'remove',
		issueId: string,
		ids: string[],
		beforeDispatch: () => boolean,
	): Promise<void> {
		const options = this.issueMutationOptions(token, beforeDispatch);
		if (selection === 'labels') {
			const labels = { issueGraphQLId: issueId, labelGraphQLIds: ids };
			return action === 'add'
				? this.github.addIssueLabels(labels, options)
				: this.github.removeIssueLabels(labels, options);
		}

		const input = { issueGraphQLId: issueId, assigneeGraphQLIds: ids };
		return action === 'add'
			? this.github.addIssueAssignees(input, options)
			: this.github.removeIssueAssignees(input, options);
	}

	getScopesForProvider(providerId: IntegrationIds): string[] | undefined {
		return this.providers[providerId]?.scopes;
	}

	getProviderDomain(providerId: IntegrationIds): string | undefined {
		return this.providers[providerId]?.domain;
	}

	getProviderPullRequestsPagingMode(providerId: IntegrationIds): PagingMode | undefined {
		return this.providers[providerId]?.pullRequestsPagingMode;
	}

	getProviderIssuesPagingMode(providerId: IntegrationIds): PagingMode | undefined {
		return this.providers[providerId]?.issuesPagingMode;
	}

	providerSupportsPullRequestFilters(providerId: IntegrationIds, filters: PullRequestFilter[]): boolean {
		return (
			this.providers[providerId]?.supportedPullRequestFilters != null &&
			filters.every(filter => this.providers[providerId]?.supportedPullRequestFilters?.includes(filter))
		);
	}

	providerSupportsIssueFilters(providerId: IntegrationIds, filters: IssueFilter[]): boolean {
		return (
			this.providers[providerId]?.supportedIssueFilters != null &&
			filters.every(filter => this.providers[providerId]?.supportedIssueFilters?.includes(filter))
		);
	}

	/** See {@link isRepoIdsInput}, which owns the rule; kept as a method because callers reach it through the api. */
	isRepoIdsInput(input: unknown): input is (string | number)[] {
		return isRepoIdsInput(input);
	}

	private async getProviderSession(
		provider: ProviderInfo,
		connectionId?: string,
	): Promise<ProviderAuthenticationSession | undefined> {
		const providerDescriptor = connectionId
			? { domain: provider.domain, scopes: provider.scopes, connectionId: connectionId, cloud: true }
			: { domain: provider.domain, scopes: provider.scopes };
		try {
			const authProvider = await this.authenticationService.get(provider.id);
			return await authProvider.getSession(providerDescriptor, { createIfNeeded: undefined });
		} catch {
			return undefined;
		}
	}

	private async ensureProviderToken<T extends IntegrationIds>(
		tokenOptInfo: TokenOptInfo<T>,
	): Promise<{ provider: ProviderInfo; tokenWithInfo: TokenWithInfo<T> }> {
		const providerId = tokenOptInfo.providerId;
		const provider = this.providers[providerId];
		if (provider == null) {
			throw new Error(`Provider with id ${providerId} not registered`);
		}

		if (providerId !== provider.id) {
			throw new Error(`Provider id mismatch: expected ${providerId} but got ${provider.id}`);
		}

		if (tokenOptInfo.accessToken) return { provider: provider, tokenWithInfo: tokenOptInfo };

		const connectionId = 'connectionId' in tokenOptInfo ? tokenOptInfo.connectionId : undefined;
		const session = await this.getProviderSession(provider, connectionId);
		if (session == null) {
			throw new Error(`Not connected to provider ${providerId}`);
		}

		return { provider: provider, tokenWithInfo: toTokenWithInfo(providerId, session) };
	}

	private async ensureProviderTokenAndFunction<T extends IntegrationIds>(
		tokenOptInfo: TokenOptInfo<T>,
		providerFn: keyof ProviderInfo,
	): Promise<{ provider: ProviderInfo; tokenWithInfo: TokenWithInfo<T> }> {
		const { provider, tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);
		const providerId = tokenOptInfo.providerId;

		if (provider[providerFn] == null) {
			throw new Error(`Provider with id ${providerId} does not support function: ${providerFn}`);
		}

		return { provider: provider, tokenWithInfo: tokenWithInfo };
	}

	private handleProviderError<T>(tokenWithInfo: TokenWithInfo, error: any): T {
		const providerId = tokenWithInfo.providerId;
		const provider = this.providers[providerId];
		if (provider == null) {
			throw new Error(`Provider with id ${providerId} not registered`);
		}

		return throwProviderError(tokenWithInfo, error);
	}

	async getPagedResult<T>(
		args: any,
		providerFn:
			| ((
					input: any,
					options?: { token?: string; isPAT?: boolean; baseUrl?: string },
			  ) => Promise<{ data: NonNullable<T>[]; pageInfo?: PageInfo; metadata?: CollectionMetadata }>)
			| undefined,
		tokenWithInfo: TokenWithInfo,
		cursor: string = '{}',
		isPAT: boolean = false,
		baseUrl?: string,
	): Promise<ProviderApiPagedResult<T>> {
		let cursorInfo;
		try {
			cursorInfo = JSON.parse(cursor);
		} catch {
			cursorInfo = {};
		}
		const cursorValue = cursorInfo.value;
		const cursorType = cursorInfo.type;
		// An explicit numbered `page` request wins over a page-typed cursor; otherwise follow the cursor. A
		// live cursor-typed cursor still takes precedence so an in-flight continuation is never clobbered.
		const requestedPage: number | undefined = typeof args?.page === 'number' ? args.page : undefined;
		const requestedPageSize: number | undefined = typeof args?.pageSize === 'number' ? args.pageSize : undefined;
		let cursorOrPage = {};
		if (requestedPage != null && cursorType !== 'cursor') {
			cursorOrPage = { page: requestedPage };
		} else if (cursorType === 'page') {
			cursorOrPage = { page: cursorValue };
		} else if (cursorType === 'cursor') {
			cursorOrPage = { cursor: cursorValue };
		}

		// Strip the caller's paging keys so `getPagedResult` fully controls them; otherwise `args.page` could
		// survive alongside a resolved `cursor` (or the raw serialized wrapper `args.cursor` could leak in when
		// following a page), letting the provider clobber the continuation we intended.
		const { page: _page, pageSize: _pageSize, cursor: _cursor, ...restArgs } = args ?? {};
		const input = {
			...restArgs,
			...cursorOrPage,
			// `pageSize` is honored by numbered providers; GitHub reads `maxPageSize`. Set both so whichever
			// the resolved provider understands takes effect; the other is ignored.
			...(requestedPageSize != null ? { pageSize: requestedPageSize, maxPageSize: requestedPageSize } : {}),
		};

		try {
			const result = await providerFn?.(input, {
				token: tokenWithInfo.accessToken,
				isPAT: isPAT,
				baseUrl: baseUrl,
			});
			if (result == null) {
				const continuationWasRequested =
					(cursor != null && cursor !== '{}') || (requestedPage != null && requestedPage > 1);
				return continuationWasRequested
					? {
							values: [],
							paging: { cursor: '{}', more: false, truncated: true },
							metadata: { completeness: 'partial' },
						}
					: { values: [] };
			}

			const pageInfo = result.pageInfo;
			const hasMore = pageInfo?.hasNextPage ?? false;

			let nextCursor = '{}';
			if (pageInfo?.endCursor != null) {
				nextCursor = JSON.stringify({ value: pageInfo.endCursor, type: 'cursor' });
			} else if (pageInfo?.nextPage != null) {
				nextCursor = JSON.stringify({ value: pageInfo.nextPage, type: 'page' });
			}
			const continuationBroken = hasMore && (nextCursor === '{}' || nextCursor === cursor);
			const normalizedMetadata = mergeCollectionMetadata(
				withValidSkippedItems(result.metadata),
				continuationBroken ? { completeness: 'partial' } : undefined,
			);

			// SDK collection completeness is independent from provider-native pagination: a result can expose a
			// real next page (`more`) and still have a failed sibling scope (`partial`/`unknown`). Surface the
			// latter as `truncated` so consumers treat the page as incomplete. Absent metadata (old providers,
			// test doubles) leaves `truncated` unset for backward compatibility. Shares the incompleteness
			// predicate with the facade assessment so one metadata object can't be truncated there and whole here.
			const truncated = isIncompleteCollection(normalizedMetadata) ? true : undefined;

			return {
				values: result.data,
				paging: {
					cursor: nextCursor,
					more: hasMore && !continuationBroken,
					truncated: truncated,
					// Numbered-page metadata; left undefined by cursor-based providers (which don't report a
					// currentPage), so we never echo the requested page for a provider that ignored it.
					page: pageInfo?.currentPage ?? undefined,
					pageSize: requestedPageSize,
					nextPage: pageInfo?.nextPage ?? undefined,
					totalPages: pageInfo?.totalPages ?? undefined,
					totalCount: pageInfo?.totalCount ?? undefined,
				},
				metadata: normalizedMetadata,
			};
		} catch (e) {
			return this.handleProviderError<ProviderApiPagedResult<T>>(tokenWithInfo, e);
		}
	}

	async getRepo(
		tokenOptInfo: TokenOptInfo,
		owner: string,
		name: string,
		project?: string,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderRepository | undefined> {
		const providerId = tokenOptInfo.providerId;
		const isAzureDevOps =
			providerId === GitCloudHostIntegrationId.AzureDevOps ||
			providerId === GitSelfManagedHostIntegrationId.AzureDevOpsServer;
		if (isAzureDevOps) {
			if (project == null) return undefined;

			const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
				tokenOptInfo,
				'getRepoOfProjectFn',
			);
			const token = tokenWithInfo.accessToken;

			try {
				const result = await provider['getRepoOfProjectFn']?.(
					{ namespace: owner, name: name, project: project },
					{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
				);
				return result?.data;
			} catch (e) {
				return this.handleProviderError<ProviderRepository>(tokenWithInfo, e);
			}
		} else {
			const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getRepoFn');
			const token = tokenWithInfo.accessToken;

			try {
				const result = await provider['getRepoFn']?.(
					{ namespace: owner, name: name, project: project },
					{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
				);
				return result?.data;
			} catch (e) {
				if (isGraphQLRepoNotFoundError(e)) throw new RequestNotFoundError(toError(e));
				return this.handleProviderError<ProviderRepository>(tokenWithInfo, e);
			}
		}
	}

	/**
	 * One pull request by repository and number, in any state. `undefined` when the provider reports it absent:
	 * a `null` from GitLab (which alone is NOT proof — see the GitLab batch hook), or, from Azure DevOps, a 404
	 * whose body names the pull request, repository or project as not found (see
	 * {@link azurePullRequestNotFoundTypeKeys}). Any other Azure error, including a 410 or a 404 that isn't that
	 * shape (e.g. a wrong path answering with an HTML page), goes through `handleProviderError` and fails instead.
	 */
	async getPullRequestForRepo(
		tokenOptInfo: TokenOptInfo,
		repo: ProviderRepoInput,
		number: number,
		options?: { isPAT?: boolean; baseUrl?: string; includeRemoteInfo?: boolean },
	): Promise<ProviderPullRequest | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestForRepoFn',
		);
		const providerId = tokenWithInfo.providerId;

		try {
			const result = await provider.getPullRequestForRepoFn?.(
				{ repo: repo, number: number, includeRemoteInfo: options?.includeRemoteInfo },
				{ token: tokenWithInfo.accessToken, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
			);
			return result?.data ?? undefined;
		} catch (e) {
			// Azure DevOps throws on a missing pull request instead of answering `{ data: null }`.
			if (isAzureProviderId(providerId) && isAzureNotFoundResponse(e, azurePullRequestNotFoundTypeKeys)) {
				return undefined;
			}

			return this.handleProviderError<ProviderPullRequest | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * Azure DevOps pull requests into a repository whose source is `refs/heads/{branch}`, in every status, as Azure
	 * returns them, at most `top`. provider-apis' pull request list has no source-branch filter, so this asks Azure
	 * directly, with the credential provider-apis would send.
	 *
	 * `undefined` only when Azure itself says the repository or project doesn't exist, by the same rule as
	 * {@link getPullRequestForRepo}; every other failure, including a 404 that isn't that shape, throws.
	 */
	async getAzurePullRequestsForBranch(
		tokenOptInfo: TokenOptInfo,
		repo: { namespace: string; project: string; name: string },
		branch: string,
		top: number,
		options: { isPAT?: boolean; baseUrl?: string },
	): Promise<AzurePullRequest[] | undefined> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);
		const token = tokenWithInfo.accessToken;

		const baseUrl = (options.baseUrl ?? azureDevOpsBaseUrl).replace(/\/$/, '');
		const params = new URLSearchParams({
			'searchCriteria.sourceRefName': `refs/heads/${branch}`,
			'searchCriteria.status': 'all',
			$top: String(top),
		});
		const url = `${baseUrl}/${encodeAzurePathSegment(repo.namespace)}/${encodeAzurePathSegment(repo.project)}/_apis/git/repositories/${encodeAzurePathSegment(repo.name)}/pullrequests?${params.toString()}`;

		try {
			const result = await this.request<{ value?: AzurePullRequest[] }>({
				url: url,
				headers: { Authorization: azureAuthorization(token, options.isPAT) },
			});
			const pullRequests = result.body?.value;
			if (pullRequests == null) throw new Error('Azure DevOps returned no pull requests');

			return pullRequests;
		} catch (e) {
			if (isAzureNotFoundResponse(e, azurePullRequestNotFoundTypeKeys)) return undefined;

			return this.handleProviderError<AzurePullRequest[] | undefined>(tokenWithInfo, e);
		}
	}

	async getAzureGroupIdsForUser(
		tokenOptInfo: TokenOptInfo,
		namespace: string,
		userId: string,
		options: { isPAT?: boolean; baseUrl?: string },
	): Promise<string[]> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);
		const token = tokenWithInfo.accessToken;

		const baseUrl = options.baseUrl?.replace(/\/$/, '');
		const identityBaseUrl =
			baseUrl == null || (options.isPAT && baseUrl === azureDevOpsBaseUrl) ? azureDevOpsIdentityBaseUrl : baseUrl;
		const base = `${identityBaseUrl}/${encodeAzurePathSegment(namespace)}`;
		const headers = {
			Authorization: azureAuthorization(token, options.isPAT),
			'Content-Type': 'application/json',
		};

		let memberOf: unknown;
		try {
			const resource = await this.getAzureRestResource(tokenWithInfo, namespace, 'identities', options, '5.0');
			const params = new URLSearchParams({
				identityIds: userId,
				queryMembership: 'Expanded',
				'api-version': resource.apiVersion,
			});
			const user = await this.request<{ value?: { memberOf?: unknown }[] }>({
				url: `${base}/_apis/identities?${params.toString()}`,
				headers: headers,
			});
			memberOf = user.body?.value?.[0]?.memberOf;
		} catch (e) {
			return this.handleProviderError<string[]>(tokenWithInfo, e);
		}

		if (!Array.isArray(memberOf) || memberOf.some(d => typeof d !== 'string')) {
			throw new Error('Azure DevOps returned no group membership for the current user');
		}
		if (memberOf.length === 0) return [];

		const chunks: string[][] = [];
		for (let i = 0; i < memberOf.length; i += azureIdentityBatchSize) {
			chunks.push(memberOf.slice(i, i + azureIdentityBatchSize));
		}
		const batches: unknown[] = [];
		try {
			const resource = await this.getAzureRestResource(
				tokenWithInfo,
				namespace,
				'identityBatch',
				options,
				'5.0-preview.1',
			);
			for (const descriptors of chunks) {
				const batch = await this.request<{ value?: unknown }>({
					url: `${base}/_apis/identitybatch?api-version=${resource.apiVersion}`,
					method: 'POST',
					headers: headers,
					body: JSON.stringify({ descriptors: descriptors, queryMembership: 'None' }),
				});
				batches.push(batch.body?.value);
			}
		} catch (e) {
			return this.handleProviderError<string[]>(tokenWithInfo, e);
		}

		if (batches.some((batch, i) => !Array.isArray(batch) || batch.length !== chunks[i].length)) {
			throw new Error('Azure DevOps did not resolve every group of the current user');
		}

		const groups = (batches as ({ id?: unknown } | null)[][]).flat();
		return groups.flatMap((g: { id?: unknown } | null) => {
			if (g == null) return [];
			if (typeof g.id !== 'string') throw new Error('Azure DevOps returned a group without its id');

			return [g.id];
		});
	}

	/**
	 * One issue by repository and number through provider-apis' GitLab `getIssue`, in the shape its list reads
	 * return. Strict, unlike {@link getIssue}: `undefined` only when provider-apis reports the project or issue
	 * missing, which alone is NOT proof (see the GitLab batch hook), and never for an HTTP status — a 404 there
	 * means a wrong endpoint, so it fails instead of reading as absent.
	 */
	async getIssueForRepo(
		tokenOptInfo: TokenOptInfo,
		repo: { namespace: string; name: string },
		number: number,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderIssue | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getIssueFn');

		try {
			const result = await provider.getIssueFn?.(
				{ namespace: repo.namespace, name: repo.name, number: String(number) },
				{ token: tokenWithInfo.accessToken, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
			);
			if (result?.data == null) throw new Error(`No data returned for issue ${number}`);

			return result.data;
		} catch (e) {
			if (
				e instanceof Error &&
				(repoNotFoundMessage.test(e.message) || gitLabIssueNotFoundMessage.test(e.message))
			) {
				return undefined;
			}

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}
	}

	private async getAzureRestResource(
		token: TokenWithInfo,
		namespace: string,
		resource: AzureDevOpsRestResource,
		options?: { isPAT?: boolean; baseUrl?: string },
		version?: string,
	): Promise<AzureDevOpsRestResourceInfo> {
		try {
			encodeAzurePathSegment(namespace);
			const result = await this.azureRestApi.getRestApiResource(
				{ namespace: namespace, resource: resource, version: version },
				{ ...options, token: token.accessToken },
			);
			if (result == null) throw new Error(`Azure DevOps REST resource ${resource} is unavailable`);

			return result;
		} catch (ex) {
			return this.handleProviderError(token, ex);
		}
	}

	/**
	 * One Azure DevOps work item by id, converted as provider-apis converts its list rows (see
	 * {@link fromAzureWorkItemToProviderIssue}). provider-apis has no single work item read, so this asks Azure
	 * directly, with the credential provider-apis would send, and expands links as its list read does: the HTML
	 * link is the issue's `url`.
	 *
	 * `undefined` only when Azure itself says the work item or the project doesn't exist (see
	 * {@link azureWorkItemNotFoundTypeKeys}). Every other failure throws, including a 410, a 404 that isn't that
	 * shape, an empty response, a work item the SDK's conversion would skip, and one in another project.
	 */
	async getAzureWorkItem(
		tokenOptInfo: TokenOptInfo,
		scope: { namespace: string; project: string },
		id: number,
		options: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderIssue | undefined> {
		const { tokenWithInfo: providedToken } = await this.ensureProviderToken(tokenOptInfo);
		const tokenWithInfo = { ...providedToken };
		const token = tokenWithInfo.accessToken;

		const baseUrl = (options.baseUrl ?? azureDevOpsBaseUrl).replace(/\/$/, '');
		const requestOptions = { baseUrl: baseUrl, isPAT: options.isPAT ?? false };
		const encodedProject = encodeAzurePathSegment(scope.project);
		const resource = await this.getAzureRestResource(tokenWithInfo, scope.namespace, 'workItems', requestOptions);
		const params = new URLSearchParams({ $expand: 'Links', 'api-version': resource.apiVersion });
		const projectPath = resource.projectScoped ? `/${encodedProject}` : '';
		const url = `${baseUrl}/${encodeAzurePathSegment(scope.namespace)}${projectPath}/_apis/wit/workitems/${id}?${params.toString()}`;

		let workItem: AzureWorkItemResponse | null | undefined;
		try {
			const result = await this.request<AzureWorkItemResponse | null>({
				url: url,
				headers: { Authorization: azureAuthorization(token, requestOptions.isPAT) },
			});
			workItem = result.body;
		} catch (e) {
			if (isAzureNotFoundResponse(e, azureWorkItemNotFoundTypeKeys)) return undefined;

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}

		// The route's project is not trusted to scope the read: work item ids are unique across the organization, and
		// one from another project must not answer for this coordinate. Azure compares project names
		// case-insensitively.
		const project = workItem?.fields?.['System.TeamProject'];
		if (typeof project !== 'string' || !project.trim()) {
			throw new Error(`Azure DevOps work item ${id} has no project`);
		}

		if (project.toLowerCase() !== scope.project.toLowerCase()) {
			throw new Error(`Azure DevOps work item ${id} is in project '${project}', not '${scope.project}'`);
		}

		const issue =
			workItem != null ? fromAzureWorkItemToProviderIssue(workItem, scope.namespace, scope.project) : undefined;
		if (issue == null) throw new Error(`Azure DevOps returned no readable work item ${id}`);

		// Metadata failures say nothing about the work item's existence, so keep them outside the not-found handling.
		const [htmlFields] = await Promise.all([
			this.getAzureWorkItemHtmlFields(tokenWithInfo, scope, workItem?.fields, requestOptions),
			this.classifyAzureIssueStates([issue], tokenWithInfo, scope.namespace, scope.project, requestOptions),
		]);
		Object.assign(issue, toAzureWorkItemDescriptionFields(workItem?.fields, htmlFields));

		return issue;
	}

	/**
	 * The cheap check behind the batch issue read's etags: `ids` (at most `azureWorkItemsEtagFieldsMaxIds`) in ONE
	 * request, where {@link getAzureWorkItem} reads one work item per request, selecting only
	 * `azureWorkItemEtagFieldNames`. Asked with `errorPolicy=omit`, without which one missing id fails the whole
	 * request; Azure then leaves out every id it can't return, for whatever reason, so a caller matches the work items
	 * to its ids by `id`, never by position, and reads an omission as unknown rather than absent. Each work item comes
	 * with the workflow category its state classifies to, as {@link getAzureWorkItem} classifies it. Every failure
	 * throws, classified as {@link getAzureWorkItem} classifies it, the states reads' included.
	 */
	async getAzureWorkItemsEtagFields(
		tokenOptInfo: TokenOptInfo,
		scope: { namespace: string; project: string },
		ids: readonly number[],
		options: { isPAT?: boolean; baseUrl?: string },
	): Promise<AzureWorkItemEtagRead[]> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);
		const token = tokenWithInfo.accessToken;

		const baseUrl = (options.baseUrl ?? azureDevOpsBaseUrl).replace(/\/$/, '');
		// Commas left unencoded, as Azure documents these lists. The same `api-version` as `getAzureWorkItem`, so a
		// server that serves the full read also serves this check.
		const encodedProject = encodeAzurePathSegment(scope.project);
		const resource = await this.getAzureRestResource(tokenWithInfo, scope.namespace, 'workItems', options);
		const query = `ids=${ids.join(',')}&fields=${azureWorkItemEtagFieldNames.join(',')}&errorPolicy=omit&api-version=${resource.apiVersion}`;
		const projectPath = resource.projectScoped ? `/${encodedProject}` : '';
		const url = `${baseUrl}/${encodeAzurePathSegment(scope.namespace)}${projectPath}/_apis/wit/workitems?${query}`;

		try {
			const result = await this.request<{ value?: (AzureWorkItemResponse | null)[] } | null>({
				url: url,
				headers: { Authorization: options.isPAT ? `Basic ${base64(`:${token}`)}` : `Bearer ${token}` },
			});
			const workItems = result.body?.value;
			if (!Array.isArray(workItems)) throw new Error('Azure DevOps returned no work items');

			// Documented to answer an omitted id with `null` in its place; it has been seen to drop it instead.
			const readable = workItems.filter(w => w != null);
			// Built as `fromAzureWorkItemToProviderIssue` builds the full read's state and type, so both classify alike.
			const issues = readable.map((w): AzureClassifiableIssue => {
				const state = w.fields?.['System.State'];
				const type = w.fields?.['System.WorkItemType'];
				return {
					type: typeof type === 'string' ? type : undefined,
					state: typeof state === 'string' && state ? { name: state } : undefined,
				};
			});
			await this.classifyAzureIssueStates(issues, tokenWithInfo, scope.namespace, scope.project, options);
			return readable.map((w, i) => ({ workItem: w, category: issues[i].state?.category }));
		} catch (e) {
			return this.handleProviderError<AzureWorkItemEtagRead[]>(tokenWithInfo, e);
		}
	}

	/**
	 * The cheap check behind the batch pull request read's etags: one pull request as Azure DevOps returns it, by the
	 * same request {@link getPullRequestForRepo} has provider-apis send, but without the repository read it adds for
	 * clone URLs. `undefined` only by the same not-found rule as {@link getPullRequestForRepo}; every other failure
	 * throws.
	 */
	async getAzurePullRequest(
		tokenOptInfo: TokenOptInfo,
		repo: { namespace: string; project: string; name: string },
		id: number,
		options: { isPAT?: boolean; baseUrl?: string },
	): Promise<AzurePullRequest | undefined> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);
		const token = tokenWithInfo.accessToken;

		const baseUrl = (options.baseUrl ?? azureDevOpsBaseUrl).replace(/\/$/, '');
		encodeAzurePathSegment(repo.project);
		encodeAzurePathSegment(repo.name);
		const resource = await this.getAzureRestResource(tokenWithInfo, repo.namespace, 'pullRequests', options);
		const url = `${baseUrl}/${encodeAzurePathSegment(repo.namespace)}/${encodeAzurePathSegment(repo.project)}/_apis/git/repositories/${encodeAzurePathSegment(repo.name)}/pullrequests/${id}?api-version=${resource.apiVersion}`;

		try {
			const result = await this.request<AzurePullRequest | null>({
				url: url,
				headers: { Authorization: options.isPAT ? `Basic ${base64(`:${token}`)}` : `Bearer ${token}` },
			});
			if (result.body == null) throw new Error(`Azure DevOps returned no pull request ${id}`);

			return result.body;
		} catch (e) {
			if (isAzureNotFoundResponse(e, azurePullRequestNotFoundTypeKeys)) return undefined;

			return this.handleProviderError<AzurePullRequest | undefined>(tokenWithInfo, e);
		}
	}

	async getCurrentUser(
		tokenOptInfo: TokenOptInfo,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getCurrentUserFn');
		const token = tokenWithInfo.accessToken;

		try {
			return (
				await provider.getCurrentUserFn?.(
					{},
					{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
				)
			)?.data;
		} catch (e) {
			return this.handleProviderError<ProviderAccount>(tokenWithInfo, e);
		}
	}

	async getCurrentUserForInstance(
		tokenOptInfo: TokenOptInfo,
		namespace: string,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getCurrentUserForInstanceFn',
		);
		const token = tokenWithInfo.accessToken;

		return (
			await provider.getCurrentUserForInstanceFn?.(
				{ namespace: namespace },
				{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
			)
		)?.data;
	}

	async getCurrentUserForResource(
		tokenOptInfo: TokenWithInfo,
		resourceId: string,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getCurrentUserForResourceFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			return (
				await provider.getCurrentUserForResourceFn?.(
					{ resourceId: resourceId },
					{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
				)
			)?.data;
		} catch (e) {
			return this.handleProviderError<ProviderAccount>(tokenWithInfo, e);
		}
	}

	getBitbucketPullRequestWriter(
		options: BitbucketPullRequestCreateCapabilityOptions,
		session: ProviderAuthenticationSession,
		isSessionCurrent: TrackedSession,
		ledger: BitbucketPullRequestWriteLedger,
	): Promise<BitbucketPullRequestWriter> {
		return BitbucketPullRequestWriter.connect(
			// KEEP: no await between this check and the fetch, so a retirement cannot land in between.
			o =>
				o.method != null && o.method !== 'GET' && isSessionCurrent.isRetired()
					? Promise.reject(new BitbucketPullRequestWriteError('no-connection'))
					: this.request(o),
			session.accessToken,
			options,
			isSessionCurrent,
			ledger,
		);
	}

	async getBitbucketServerPullRequestWriter(
		options: BitbucketServerPullRequestWriteScope,
		connection: BitbucketServerWriteConnection,
	): Promise<BitbucketServerPullRequestWriter> {
		const http = this.authenticationService.ctx.http;
		const canRequest = () => connection.isAccessEnabled() && !connection.isSessionCurrent.isRetired();
		if (!(await connection.isSessionCurrent()) || !canRequest()) {
			throw new BitbucketServerPullRequestWriteError('no-connection');
		}

		const request: ProviderRequestFunction = async <T>(o: ProviderRequestOptions) => {
			const ignoreSSL = connection.getIgnoreSSLErrors();
			const verifyRead = () => {
				if ((o.method == null || o.method === 'GET') && !canRequest()) {
					throw new BitbucketServerPullRequestWriteError('no-connection');
				}
			};
			let response;
			try {
				response = await http.wrapForForcedInsecureSSL(ignoreSSL, () => {
					if (!canRequest() || ignoreSSL !== connection.getIgnoreSSLErrors()) {
						throw new BitbucketServerPullRequestWriteError('no-connection');
					}
					return this.request<T>({ ...o, redirect: 'error' });
				});
			} catch (ex) {
				verifyRead();
				throw ex;
			}
			verifyRead();
			return response;
		};
		return BitbucketServerPullRequestWriter.connect(
			{
				request: request,
				accessToken: connection.session.accessToken,
				installationUrl: connection.installationUrl,
				connectionId: connection.session.id,
				isSessionCurrent: connection.isSessionCurrent,
				isConnectionCurrent: canRequest,
				getAccountId: async username => {
					const { data: user } = await new BitbucketServer({ request: request }).getCurrentUser(
						{},
						{
							token: connection.session.accessToken,
							baseUrl: `${connection.installationUrl}/rest/api/1.0`,
						},
					);
					return user != null && sameIdentifier(user.username, username) ? user.id : undefined;
				},
			},
			options,
		);
	}

	getAzurePullRequestWriter(
		options: AzurePullRequestCreateCapabilityOptions,
		session: ProviderAuthenticationSession,
		isSessionCurrent: () => Promise<boolean>,
	): Promise<AzurePullRequestWriter> {
		return AzurePullRequestWriter.connect(
			this.request,
			{
				accessToken: session.accessToken,
				accountsAuthorization: azureAuthorization(session.accessToken, true),
				gitAuthorization: azureAuthorization(session.accessToken, false),
			},
			options,
			isSessionCurrent,
		);
	}

	getAzureServerPullRequestWriter(
		options: AzureServerPullRequestWriteScope,
		connection: AzureServerWriteConnection,
	): Promise<AzurePullRequestWriter> {
		const transport = this.getAzureServerWriteTransport(
			connection,
			() => new AzurePullRequestWriteError('no-connection'),
		);
		return AzurePullRequestWriter.connectServer(
			transport.request,
			azureAuthorization(connection.session.accessToken, true),
			options,
			connection.route,
			async () => {
				// KEEP: a preview answer is never a write contract; step down to the newest released major.
				for (const requested of ['7.0', '6.0', '5.0']) {
					const version = await transport.negotiate('pullRequests', requested);
					if (!version?.includes('-preview')) return toAzureServerApiVersion(version);
				}
				return undefined;
			},
			connection.isSessionCurrent,
		);
	}

	getAzureWorkItemWriter(
		options: AzureServicesWorkItemWriteScope,
		session: ProviderAuthenticationSession,
		isSessionCurrent: () => Promise<boolean>,
	): Promise<AzureWorkItemWriter> {
		return AzureWorkItemWriter.connect(
			this.request,
			{
				accessToken: session.accessToken,
				authorization: azureAuthorization(session.accessToken, true),
			},
			options,
			isSessionCurrent,
		);
	}

	getAzureServerWorkItemWriter(
		options: AzureServerWorkItemWriteScope,
		connection: AzureServerWriteConnection,
	): Promise<AzureWorkItemWriter> {
		const transport = this.getAzureServerWriteTransport(connection, () => new WorkItemWriteNotDispatchedError());
		return AzureWorkItemWriter.connectServer(
			transport.request,
			azureAuthorization(connection.session.accessToken, true),
			options,
			connection.route.collectionUrl,
			async () => toAzureServerApiVersion(await transport.negotiate('workItems', '7.0')),
			() => transport.negotiate('workItemTypeStates', '7.1'),
			connection.isSessionCurrent,
		);
	}

	private createAzureServerDiscoveryApi(): AzureDevOps {
		const request: ProviderRequestFunction = o => this.request({ ...o, redirect: 'error' });
		return new AzureDevOps({ request: request });
	}

	private getAzureServerWriteTransport(
		connection: AzureServerWriteConnection,
		notDispatched: () => Error,
	): {
		request: ProviderRequestFunction;
		negotiate: (resource: AzureDevOpsRestResource, version: string) => Promise<string | undefined>;
	} {
		const http = this.authenticationService.ctx.http;
		return {
			request: (o, intent) =>
				http.wrapForForcedInsecureSSL(connection.ignoreSSLErrors, () =>
					// KEEP: no await between this check and the fetch, so a retirement cannot land in between.
					o.method != null && o.method !== 'GET' && connection.isSessionCurrent.isRetired()
						? Promise.reject(notDispatched())
						: this.request(o, intent),
				),
			negotiate: async (resource, version) =>
				(
					await http.wrapForForcedInsecureSSL(connection.ignoreSSLErrors, () =>
						this.azureServerDiscoveryApi.getRestApiResource(
							{ namespace: connection.route.collection, resource: resource, version: version },
							{
								token: connection.session.accessToken,
								isPAT: true,
								baseUrl: connection.route.collectionBaseUrl,
							},
						),
					)
				)?.apiVersion,
		};
	}

	async getJiraServerIssueWriter(
		options: Extract<IssueTrackerWriteConnection, { providerId: IssuesSelfManagedHostIntegrationId.JiraServer }>,
		session: ProviderAuthenticationSession,
		isCurrent: () => boolean,
		isSessionCurrent: () => Promise<boolean>,
		getIgnoreSSLErrors: () => boolean | 'force',
	): Promise<JiraIssueWriter> {
		const verify = async () => isCurrent() && (await isSessionCurrent()) && isCurrent();
		if (session.id !== options.connectionId || !session.accessToken || !(await verify())) {
			throw new JiraIssueWriteError('no-connection');
		}

		const request: ProviderRequestFunction = (o, intent) => {
			const ignoreSSLErrors = getIgnoreSSLErrors();
			return this.authenticationService.ctx.http.wrapForForcedInsecureSSL(ignoreSSLErrors, () => {
				if (!isCurrent() || ignoreSSLErrors !== getIgnoreSSLErrors()) {
					return Promise.reject(new JiraIssueWriteError('no-connection'));
				}

				return this.request(o, intent);
			});
		};
		return JiraIssueWriter.connectServer(request, session, options, verify);
	}

	async getJiraIssueWriter(options: IssueTrackerWriteConnection): Promise<JiraIssueWriter | undefined> {
		const provider = this.providers[options.providerId];
		if (provider == null || provider.id !== options.providerId) return undefined;

		const session = await this.getProviderSession(provider, options.connectionId);
		if (session?.id !== options.connectionId || !session.accessToken) return undefined;

		const isSessionCurrent = this.authenticationService.trackStoredSession(options.providerId, session);
		return JiraIssueWriter.connect(this.request, session.accessToken, options, isSessionCurrent);
	}

	async getJiraResourcesForCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Jira>,
	): Promise<ProviderJiraResource[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraResourcesForCurrentUserFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			return (await provider.getJiraResourcesForCurrentUserFn?.({ token: token }))?.data;
		} catch (e) {
			return this.handleProviderError<ProviderJiraResource[] | undefined>(tokenWithInfo, e);
		}
	}

	async getLinearOrganization(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
	): Promise<ProviderLinearOrganization | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getLinearOrganizationFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const x = await provider.getLinearOrganizationFn?.({ token: token });
			const y = x?.data;
			return y;
		} catch (e) {
			return this.handleProviderError<ProviderLinearOrganization | undefined>(tokenWithInfo, e);
		}
	}

	async getLinearTeamsForCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
	): Promise<ProviderLinearTeam[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getLinearTeamsForCurrentUserFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			return (await provider.getLinearTeamsForCurrentUserFn?.({ token: token }))?.data;
		} catch (e) {
			return this.handleProviderError<ProviderLinearTeam[] | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * One page of the workspace's Linear Projects (Linear's `Project` entity, not its teams). Follow `paging.cursor`.
	 */
	async getLinearProjects(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
		options?: { cursor?: string },
	): Promise<ProviderApiPagedResult<ProviderLinearProject>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getLinearProjectsFn',
		);
		return this.getPagedResult<ProviderLinearProject>(
			{},
			provider.getLinearProjectsFn,
			tokenWithInfo,
			options?.cursor,
		);
	}

	/**
	 * Reads issues scoped to Linear teams/projects/labels/assignees (Linear's issue-list filter). One page per
	 * call — follow `paging.cursor`. `assignees` takes Linear user ids (the viewer's `id`), not names.
	 */
	async getLinearIssues(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
		input: {
			teams?: string[];
			projects?: string[];
			labels?: string[];
			/** Linear user ids (the viewer's `id`), not names. */
			assignees?: string[];
			/** Linear user ids whose GitHub-synced issues (created by one of them) to read as well, ORed with `assignees`. */
			githubSyncedCreators?: string[];
			/** Omitted reads open issues (workflow state type other than `completed`/`canceled`). */
			states?: GitIssueState[];
			search?: string[];
		},
		options?: PagingInput & {
			/** See {@link GetIssuesOptions.sort}. Linear expresses `created`/`updated`, descending only. */
			sort?: IssueSorting;
		},
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getLinearIssuesFn',
		);
		return this.getPagedResult<ProviderIssue>(
			{ ...input, ...options },
			provider.getLinearIssuesFn,
			tokenWithInfo,
			options?.cursor ?? undefined,
		);
	}

	/**
	 * The change state of up to `linearIssuesEtagMaxNumbers` issues of one Linear team, by number, in one GraphQL
	 * request. Its failures are classified as {@link getIssue}'s are, so a throttled or refused check reads the same.
	 */
	async getLinearIssuesEtagFields(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
		teamKey: string,
		numbers: readonly number[],
	): Promise<LinearIssueEtagNode[]> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);

		try {
			return await requestLinearIssuesEtagFields(this.request, tokenWithInfo.accessToken, teamKey, numbers);
		} catch (e) {
			return this.handleProviderError<LinearIssueEtagNode[]>(tokenWithInfo, e);
		}
	}

	/** Resolves Linear's current user (viewer). The viewer query returns only id/name/email/displayName. */
	async getLinearCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Linear>,
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getLinearCurrentUserFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			return (await provider.getLinearCurrentUserFn?.({ token: token }))?.data;
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getAzureResourcesForUser(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		userId: string,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderAzureResource[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAzureResourcesForUserFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			return (
				await provider.getAzureResourcesForUserFn?.(
					{ userId: userId },
					{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
				)
			)?.data;
		} catch (e) {
			return this.handleProviderError<ProviderAzureResource[] | undefined>(tokenWithInfo, e);
		}
	}

	async getBitbucketResourcesForCurrentUser(
		tokenOptInfo: TokenWithInfo<GitCloudHostIntegrationId.Bitbucket>,
	): Promise<ProviderApiPagedResult<ProviderBitbucketResource> | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getBitbucketResourcesForCurrentUserFn',
		);
		const token = tokenWithInfo.accessToken;

		// Drain every workspace page (numbered): the SDK returns 50 per page, and a user in more than one page
		// of workspaces would otherwise silently lose the rest (with them, their orgs/PRs). A scoped drain keeps
		// a successful prefix plus structured failure metadata when a later page fails.
		const result = await collectProviderPagedResult(
			async cursor => {
				try {
					const page = parsePageCursor(cursor);
					const response = await provider.getBitbucketResourcesForCurrentUserFn?.(
						{ page: page },
						{ token: token },
					);
					if (response == null) return undefined;

					const hasMore = response.pageInfo?.hasNextPage === true;
					const nextPage = response.pageInfo?.nextPage;
					return {
						values: response.data,
						paging: {
							more: hasMore,
							cursor: hasMore && nextPage != null ? toPageCursor(nextPage) : '{}',
						},
					};
				} catch (ex) {
					return this.handleProviderError<ProviderApiPagedResult<ProviderBitbucketResource>>(
						tokenWithInfo,
						ex,
					);
				}
			},
			20,
			{ providerId: tokenWithInfo.providerId },
		);
		return {
			values: result.values,
			paging: { cursor: '{}', more: false, ...(result.truncated ? { truncated: true } : {}) },
			...(result.metadata != null ? { metadata: result.metadata } : {}),
		};
	}

	async getBitbucketPullRequestsAuthoredByUserForWorkspace(
		tokenOptInfo: TokenWithInfo<GitCloudHostIntegrationId.Bitbucket>,
		userId: string,
		workspaceSlug: string,
		options?: { states?: GitPullRequestState[]; page?: number },
	): Promise<{ data: ProviderPullRequest[]; hasMore: boolean; nextPage: number | null } | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getBitbucketPullRequestsAuthoredByUserForWorkspaceFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getBitbucketPullRequestsAuthoredByUserForWorkspaceFn?.(
				{ userId: userId, workspaceSlug: workspaceSlug, states: options?.states, page: options?.page },
				{ token: token },
			);
			if (result == null) return undefined;
			return { data: result.data, hasMore: result.pageInfo.hasNextPage, nextPage: result.pageInfo.nextPage };
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getBitbucketServerPullRequestsForCurrentUser(
		tokenOptInfo: TokenWithInfo<GitSelfManagedHostIntegrationId.BitbucketServer>,
		baseUrl: string,
		options?: { states?: GitPullRequestState[]; page?: number },
	): Promise<{ data: ProviderPullRequest[]; hasMore: boolean; nextPage: number | null } | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getBitbucketServerPullRequestsForCurrentUserFn',
		);
		const token = tokenWithInfo.accessToken;
		try {
			const result = await provider.getBitbucketServerPullRequestsForCurrentUserFn?.(
				{ states: options?.states, page: options?.page },
				{ token: token, baseUrl: baseUrl },
			);
			if (result == null) return undefined;
			return { data: result.data, hasMore: result.pageInfo.hasNextPage, nextPage: result.pageInfo.nextPage };
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getJiraProjectsForResources(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Jira>,
		resourceIds: string[],
	): Promise<ProviderApiCollectionResult<ProviderJiraProject>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraProjectsForResourcesFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getJiraProjectsForResourcesFn?.(
				{ resourceIds: resourceIds },
				{ token: token },
			);
			// Preserve the SDK's per-resource completeness/failures instead of collapsing to a bare array, so the
			// Jira integration can cache only proven-successful resources and warn on the failed ones.
			return { values: result?.data ?? [], metadata: result?.metadata };
		} catch (e) {
			return this.handleProviderError<ProviderApiCollectionResult<ProviderJiraProject>>(tokenWithInfo, e);
		}
	}

	async getJiraProjectsForResource(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Jira>,
		resourceId: string,
		options?: { cursor?: string },
	): Promise<ProviderApiPagedResult<ProviderJiraProject>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraProjectsForResourceFn',
		);

		return this.getPagedResult(
			{ resourceId: resourceId },
			provider.getJiraProjectsForResourceFn,
			tokenWithInfo,
			options?.cursor,
		);
	}

	async getAzureProjectsForResource(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		namespace: string,
		options?: { cursor?: string; isPAT?: boolean; baseUrl?: string },
	): Promise<PagedResult<ProviderAzureProject>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAzureProjectsForResourceFn',
		);
		try {
			return await this.getPagedResult<ProviderAzureProject>(
				{ namespace: namespace, ...options },
				provider.getAzureProjectsForResourceFn,
				tokenWithInfo,
				options?.cursor,
				options?.isPAT,
				options?.baseUrl,
			);
		} catch (e) {
			return this.handleProviderError<PagedResult<ProviderAzureProject>>(tokenWithInfo, e);
		}
	}

	async getReposForAzureProject(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		namespace: string,
		project: string,
		options?: GetReposOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<PagedResult<ProviderRepository>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getReposForAzureProjectFn',
		);

		return this.getPagedResult<ProviderRepository>(
			{ namespace: namespace, project: project, ...options },
			provider.getReposForAzureProjectFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getGitHubOrgsForCurrentUser(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.GitHub | GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
		>,
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderHierarchyResult<ProviderGitHubOrganization>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getOrgsForCurrentUserFn',
		);

		// Drain all pages so a user in many orgs doesn't lose everything past the first page, while
		// surfacing `truncated` when the defensive backstop stops before the listing is exhausted.
		const result = await collectProviderPagedResult(
			cursor =>
				this.getPagedResult<ProviderGitHubOrganization>(
					{},
					provider.getOrgsForCurrentUserFn,
					tokenWithInfo,
					cursor,
					options?.isPAT,
					options?.baseUrl,
				),
			20,
			{ providerId: tokenWithInfo.providerId },
		);
		// This method drains internally and takes no cursor, so a backstop cursor isn't resumable by
		// callers — keep only the truncation signal rather than exposing a misleading `paging`.
		return {
			values: result.values,
			...(result.truncated ? { truncated: true } : {}),
			...(result.metadata != null ? { metadata: result.metadata } : {}),
		};
	}

	async getReposForOrg(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.GitHub | GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
		>,
		orgName: string,
		options?: GetReposOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<PagedResult<ProviderRepository>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getReposForOrgFn');

		return this.getPagedResult<ProviderRepository>(
			{ orgName: orgName },
			provider.getReposForOrgFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getReposForBitbucketWorkspace(
		tokenOptInfo: TokenWithInfo<GitCloudHostIntegrationId.Bitbucket>,
		workspace: string,
		options?: GetReposOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<PagedResult<ProviderRepository>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getReposForWorkspaceFn',
		);

		return this.getPagedResult<ProviderRepository>(
			{ workspace: workspace },
			provider.getReposForWorkspaceFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getBitbucketServerProjects(
		tokenWithInfo: TokenWithInfo<GitSelfManagedHostIntegrationId.BitbucketServer>,
		baseUrl: string,
		connectionId: string,
	): Promise<ProviderHierarchyResult<ProviderOrganization>> {
		const { paging: _paging, ...result } = await collectProviderPagedResult(
			cursor => requestBitbucketServerProjects(this.request, tokenWithInfo, baseUrl, connectionId, cursor),
			20,
			{ providerId: tokenWithInfo.providerId },
		);
		return result;
	}

	getBitbucketServerRepositories(
		tokenWithInfo: TokenWithInfo<GitSelfManagedHostIntegrationId.BitbucketServer>,
		baseUrl: string,
		connectionId: string,
		options?: { project?: string; cursor?: string },
	): Promise<ProviderApiPagedResult<ProviderRepository>> {
		return requestBitbucketServerRepositories(this.request, tokenWithInfo, baseUrl, connectionId, options);
	}

	searchBitbucketServerPullRequestsPage(
		tokenWithInfo: TokenWithInfo<GitSelfManagedHostIntegrationId.BitbucketServer>,
		options: Parameters<typeof searchBitbucketServerPullRequestsPage>[2],
		cancellation?: AbortSignal,
	): Promise<ProviderPullRequestSearchPage> {
		return searchBitbucketServerPullRequestsPage(this.request, tokenWithInfo, options, cancellation);
	}

	countBitbucketServerPullRequests(
		tokenWithInfo: TokenWithInfo<GitSelfManagedHostIntegrationId.BitbucketServer>,
		options: Parameters<typeof countBitbucketServerPullRequests>[2],
		cancellation?: AbortSignal,
	): Promise<ProviderPullRequestCount> {
		return countBitbucketServerPullRequests(this.request, tokenWithInfo, options, cancellation);
	}

	async getReposForCurrentUser(
		tokenOptInfo: TokenWithInfo<
			| GitCloudHostIntegrationId.GitHub
			| GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
			| GitCloudHostIntegrationId.GitLab
			| GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted
		>,
		options?: GetReposOptions & {
			/** GitHub `/user/repos` affiliation filter; ignored by GitLab's membership read. */
			affiliations?: ('owner' | 'collaborator' | 'organization_member')[];
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<PagedResult<ProviderRepository>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getReposForCurrentUserFn',
		);

		return this.getPagedResult<ProviderRepository>(
			options?.affiliations != null ? { affiliations: options.affiliations } : {},
			provider.getReposForCurrentUserFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getGitlabGroupsForCurrentUser(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.GitLab | GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted
		>,
		options?: { topLevelOnly?: boolean; isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderHierarchyResult<ProviderGitLabGroup>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getGroupsForCurrentUserFn',
		);

		// Drain all pages so a user in many groups doesn't lose everything past the first page, while
		// surfacing `truncated` when the defensive backstop stops before the listing is exhausted.
		const result = await collectProviderPagedResult(
			cursor =>
				this.getPagedResult<ProviderGitLabGroup>(
					{ topLevelOnly: options?.topLevelOnly },
					provider.getGroupsForCurrentUserFn,
					tokenWithInfo,
					cursor,
					options?.isPAT,
					options?.baseUrl,
				),
			20,
			{ providerId: tokenWithInfo.providerId },
		);
		// This method drains internally and takes no cursor, so a backstop cursor isn't resumable by
		// callers — keep only the truncation signal rather than exposing a misleading `paging`.
		return {
			values: result.values,
			...(result.truncated ? { truncated: true } : {}),
			...(result.metadata != null ? { metadata: result.metadata } : {}),
		};
	}

	async getPullRequestsForRepos(
		tokenOptInfo: TokenOptInfo,
		reposOrIds: ProviderReposInput,
		options?: GetPullRequestsOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderApiPagedResult<ProviderPullRequest>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestsForReposFn',
		);

		return this.getPagedResult<ProviderPullRequest>(
			{
				...(this.isRepoIdsInput(reposOrIds) ? { repoIds: reposOrIds } : { repos: reposOrIds }),
				...options,
			},
			provider.getPullRequestsForReposFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getPullRequestsForRepo(
		tokenOptInfo: TokenOptInfo,
		repo: ProviderRepoInput,
		options?: GetPullRequestsOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderApiPagedResult<ProviderPullRequest>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestsForRepoFn',
		);

		return this.getPagedResult<ProviderPullRequest>(
			{ repo: repo, ...options },
			provider.getPullRequestsForRepoFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getPullRequestsForUser(
		tokenWithInfo: TokenWithInfo<GitCloudHostIntegrationId.Bitbucket>,
		userId: string,
		options?: { isPAT?: boolean } & GetPullRequestsForUserOptions,
	): Promise<ProviderApiPagedResult<ProviderPullRequest>>;
	async getPullRequestsForUser(
		tokenWithInfo: TokenWithInfo<Exclude<IntegrationIds, GitCloudHostIntegrationId.Bitbucket>>,
		username: string,
		options?: { isPAT?: boolean } & GetPullRequestsForUserOptions,
	): Promise<ProviderApiPagedResult<ProviderPullRequest>>;
	async getPullRequestsForUser(
		tokenOptInfo: TokenWithInfo,
		usernameOrId: string,
		options?: { isPAT?: boolean } & GetPullRequestsForUserOptions,
	): Promise<ProviderApiPagedResult<ProviderPullRequest>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestsForUserFn',
		);

		return this.getPagedResult<ProviderPullRequest>(
			{
				...(tokenWithInfo.providerId === GitCloudHostIntegrationId.Bitbucket
					? { userId: usernameOrId }
					: { username: usernameOrId }),
				...options,
			},
			provider.getPullRequestsForUserFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getGitLabPullRequestsForUserAssociation(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.GitLab | GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted
		>,
		username: string,
		association: 'assigned' | 'authored' | 'reviewRequested',
		options?: {
			isPAT?: boolean;
			baseUrl?: string;
			states?: GitPullRequestState[];
			cursor?: string;
			pageSize?: number;
		},
	): Promise<ProviderApiPagedResult<ProviderPullRequest>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getGitLabPullRequestsForUserAssociationFn',
		);

		return this.getPagedResult(
			{
				username: username,
				association: association,
				states: options?.states,
				pageSize: options?.pageSize,
			},
			provider.getGitLabPullRequestsForUserAssociationFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getPullRequestsForAzureProjects(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		projects: { namespace: string; project: string }[],
		options?: {
			authorLogin?: string;
			assigneeLogins?: string[];
			reviewerId?: string;
			states?: GitPullRequestState[];
			repo?: ProviderRepoInput;
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<ProviderApiCollectionResult<ProviderPullRequest>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestsForAzureProjectsFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getPullRequestsForAzureProjectsFn?.(
				{
					projects: projects,
					authorLogin: options?.authorLogin,
					assigneeLogins: options?.assigneeLogins,
					reviewerId: options?.reviewerId,
					states: options?.states,
					repo: options?.repo,
				},
				// Azure only supports a Basic credential for this call, so it is sent as one regardless of the
				// incoming `options?.isPAT`. The secret goes over raw — provider-apis encodes it itself.
				{ token: token, isPAT: true, baseUrl: options?.baseUrl },
			);
			// The SDK's multi-project aggregate preserves successful projects and reports failed/incomplete ones
			// through `metadata` (it has no `pageInfo`); keep it so the account-wide drain can warn on the failed
			// projects and set `fetchFailed` instead of publishing a partial Azure read as complete.
			return { values: result?.data ?? [], metadata: result?.metadata };
		} catch (e) {
			return this.handleProviderError<ProviderApiCollectionResult<ProviderPullRequest>>(tokenWithInfo, e);
		}
	}

	/**
	 * Single Azure project PR read, paginated by number. Unlike {@link getPullRequestsForAzureProjects} (which
	 * aggregates across projects and exposes no paging), this returns one page plus whether more remain, so a
	 * caller can drain a project fully.
	 */
	async getPullRequestsForAzureProject(
		tokenOptInfo: TokenWithInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		project: { namespace: string; project: string },
		options?: {
			authorLogin?: string;
			assigneeLogins?: string[];
			reviewerId?: string;
			states?: GitPullRequestState[];
			repo?: ProviderRepoInput;
			page?: number;
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<{ data: ProviderPullRequest[]; hasMore: boolean; nextPage: number | null } | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getPullRequestsForAzureProjectFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getPullRequestsForAzureProjectFn?.(
				{
					namespace: project.namespace,
					project: project.project,
					authorLogin: options?.authorLogin,
					assigneeLogins: options?.assigneeLogins,
					reviewerId: options?.reviewerId,
					states: options?.states,
					repo: options?.repo,
					page: options?.page,
				},
				// Azure only supports a Basic credential for this call, so it is sent as one regardless of the
				// incoming `options?.isPAT`. The secret goes over raw — provider-apis encodes it itself.
				{ token: token, isPAT: true, baseUrl: options?.baseUrl },
			);
			if (result == null) return undefined;
			return { data: result.data, hasMore: result.pageInfo.hasNextPage, nextPage: result.pageInfo.nextPage };
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async mergePullRequest(
		tokenOptInfo: TokenWithInfo,
		pr: PullRequest,
		options?: {
			mergeMethod?: PullRequestMergeMethod;
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<boolean> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'mergePullRequestFn',
		);
		const token = tokenWithInfo.accessToken;
		const headRef = pr.refs?.head;
		if (headRef == null) return false;

		if (provider.id === GitCloudHostIntegrationId.AzureDevOps && pr.project == null) {
			return false;
		}

		try {
			await provider.mergePullRequestFn?.(
				{
					pullRequest: {
						headRef: { oid: headRef.sha },
						id: pr.id,
						number: Number.parseInt(pr.id, 10),
						repository: {
							id: pr.repository.repo,
							name: pr.repository.repo,
							project: pr.project?.name ?? '',
							owner: {
								login: pr.repository.owner,
							},
						},
						version: pr.version,
					},
					...options,
				},
				{ token: token, isPAT: options?.isPAT, baseUrl: options?.baseUrl },
			);
			return true;
		} catch (e) {
			return this.handleProviderError<boolean>(tokenWithInfo, e);
		}
	}

	async getIssuesForRepos(
		tokenOptInfo: TokenOptInfo,
		reposOrIds: ProviderReposInput,
		options?: GetIssuesOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForReposFn',
		);

		return this.getPagedResult<ProviderIssue>(
			{
				...(this.isRepoIdsInput(reposOrIds) ? { repoIds: reposOrIds } : { repos: reposOrIds }),
				...options,
			},
			provider.getIssuesForReposFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getIssuesForRepo(
		tokenOptInfo: TokenOptInfo,
		repo: ProviderRepoInput,
		options?: GetIssuesOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<PagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForRepoFn',
		);

		return this.getPagedResult<ProviderIssue>(
			{ repo: repo, ...options },
			provider.getIssuesForRepoFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getIssuesForCurrentUser(
		tokenOptInfo: TokenWithInfo,
		options?: PagingInput & {
			// Forwarded to the provider fn (GitLab's account-wide REST read); Linear ignores them.
			scope?: 'assigned_to_me' | 'all';
			assigneeUsername?: string;
			/**
			 * Narrows to issues authored by this user. Honored as of `@gitkraken/provider-apis` 0.54.0
			 * (`author_username`); it composes with `assigneeUsername` as AND, so a caller wanting the UNION of the
			 * two relationships must read each separately (see GitLab's account-wide issue read).
			 */
			authorUsername?: string;
			pageSize?: number;
			/** Linear only; GitLab's REST read ignores it. Omitted reads open issues. */
			states?: GitIssueState[];
			/** See {@link GetIssuesOptions.sort}. Forwarded to the provider fn; ordering is translated in the SDK. */
			sort?: IssueSorting;
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<PagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForCurrentUserFn',
		);
		return this.getPagedResult<ProviderIssue>(
			{
				scope: options?.scope,
				assigneeUsername: options?.assigneeUsername,
				authorUsername: options?.authorUsername,
				page: options?.page,
				pageSize: options?.pageSize,
				states: options?.states,
				sort: options?.sort,
			},
			provider.getIssuesForCurrentUserFn,
			tokenWithInfo,
			options?.cursor ?? undefined,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getIssuesForAzureProject(
		tokenOptInfo: TokenOptInfo<
			GitCloudHostIntegrationId.AzureDevOps | GitSelfManagedHostIntegrationId.AzureDevOpsServer
		>,
		namespace: string,
		project: string,
		options?: GetIssuesOptions & { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForAzureProjectFn',
		);

		const allStates =
			options?.states?.includes(GitIssueState.Open) && options.states.includes(GitIssueState.Closed);
		const workflow = allStates
			? undefined
			: await this.getAzureProjectWorkItemStates(tokenWithInfo, namespace, project, options);
		const workItemTypeStates = workflow?.selection;
		const page = await this.getPagedResult<ProviderIssue>(
			{ namespace: namespace, project: project, ...options, workItemTypeStates: workItemTypeStates },
			provider.getIssuesForAzureProjectFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);

		const result =
			workItemTypeStates?.metadata == null
				? page
				: {
						...page,
						metadata: mergeCollectionMetadata(page.metadata, workItemTypeStates.metadata),
						paging: { ...(page.paging ?? { cursor: '{}', more: false }), truncated: true },
					};

		try {
			await this.classifyAzureIssueStates(
				result.values,
				tokenWithInfo,
				namespace,
				project,
				options,
				workflow?.types,
			);
		} catch (ex) {
			// The rows are read; only some lack the category a failed states read would have given them. Keep them, as
			// a partial collection that names the project, rather than failing the page.
			return {
				...result,
				values: result.values,
				paging: { ...(result.paging ?? { cursor: '{}', more: false }), truncated: true },
				metadata: mergeCollectionMetadata(result.metadata, {
					completeness: 'partial',
					failures: [
						toCollectionScopeFailure(
							{ providerId: tokenWithInfo.providerId, resourceId: namespace, projectId: project },
							ex,
						),
					],
				}),
			};
		}

		return result;
	}

	private azureStatesScope(
		token: TokenWithInfo,
		namespace: string,
		project: string,
		options?: { baseUrl?: string; isPAT?: boolean },
	): AzureWorkItemStatesScope {
		return {
			baseUrl: options?.baseUrl ?? azureDevOpsBaseUrl,
			namespace: namespace,
			project: project,
			token: token.accessToken,
			isPAT: options?.isPAT === true,
		};
	}

	private async readAzureStatesMetadata(token: TokenWithInfo, url: string, isPAT: boolean): Promise<unknown> {
		try {
			return (
				await this.request<unknown>({
					url: url,
					headers: { Authorization: azureAuthorization(token.accessToken, isPAT) },
				})
			).body;
		} catch (ex) {
			return this.handleProviderError(token, ex);
		}
	}

	private async getAzureWorkItemHtmlFields(
		tokenWithInfo: TokenWithInfo,
		scope: { namespace: string },
		fields: AzureWorkItemResponse['fields'],
		requestOptions: { baseUrl: string; isPAT: boolean },
	): Promise<readonly AzureWorkItemHtmlField[]> {
		const token = tokenWithInfo.accessToken;
		const baseUrl = requestOptions.baseUrl;
		try {
			return await this.azureWorkItemDescriptions.getFields(
				fields,
				{ baseUrl: baseUrl, namespace: scope.namespace, token: token, isPAT: requestOptions.isPAT },
				async () => {
					const resource = await this.getAzureRestResource(
						tokenWithInfo,
						scope.namespace,
						'fields',
						requestOptions,
					);
					return (
						await this.request({
							url: `${baseUrl}/${encodeAzurePathSegment(scope.namespace)}/_apis/wit/fields?api-version=${resource.apiVersion}`,
							headers: { Authorization: azureAuthorization(token, requestOptions.isPAT) },
						})
					).body;
				},
			);
		} catch (ex) {
			Logger.warn(`Unable to read the Azure DevOps field catalog of '${scope.namespace}': ${String(ex)}`);
			return [];
		}
	}

	private getAzureTypeStates(token: TokenWithInfo, scope: AzureWorkItemStatesScope, type: string) {
		return this.azureWorkItemTypeStates.getStates(
			scope,
			type,
			async () => {
				const resource = await this.getAzureRestResource(token, scope.namespace, 'workItemTypeStates', scope);
				return this.readAzureStatesMetadata(
					token,
					getAzureWorkItemTypeStatesUrl(
						scope.baseUrl,
						scope.namespace,
						scope.project,
						type,
						resource.apiVersion,
					),
					scope.isPAT,
				);
			},
			undefined,
			async () => {
				const resource = await this.getAzureRestResource(token, scope.namespace, 'backlogConfiguration', scope);
				const path = `${encodeAzurePathSegment(scope.namespace)}/${encodeAzurePathSegment(scope.project)}/_apis/work/backlogconfiguration`;
				return this.readAzureStatesMetadata(
					token,
					`${scope.baseUrl.replace(/\/$/, '')}/${path}?api-version=${resource.apiVersion}`,
					scope.isPAT,
				);
			},
		);
	}

	private async getAzureProjectWorkItemStates(
		token: TokenWithInfo,
		namespace: string,
		project: string,
		options?: { baseUrl?: string; isPAT?: boolean },
	): Promise<AzureWorkItemStatesSnapshot> {
		const scope = this.azureStatesScope(token, namespace, project, options);
		const failureScope = { providerId: token.providerId, resourceId: namespace, projectId: project };
		let types: string[];
		try {
			types = await this.azureWorkItemTypeStates.getTypes(scope, async () => {
				const resource = await this.getAzureRestResource(token, namespace, 'workItemTypes', scope);
				return this.readAzureStatesMetadata(
					token,
					getAzureWorkItemTypesUrl(scope.baseUrl, namespace, project, resource.apiVersion),
					scope.isPAT,
				);
			});
		} catch (ex) {
			return {
				selection: {
					types: [],
					metadata: { completeness: 'partial', failures: [toCollectionScopeFailure(failureScope, ex)] },
				},
				types: new Map(),
			};
		}
		const statesByType = new Map<string, Awaited<ReturnType<AzureWorkItemStatesCache['getStates']>> | undefined>(
			types.map(type => [type, undefined]),
		);
		const results = await mapSettledBounded(types, providerFanOutConcurrency, async type => {
			const states = await this.getAzureTypeStates(token, scope, type);
			statesByType.set(type, states);
			return { name: type, states: requireAzureWorkItemStateCategories(states) };
		});
		const failures = results.flatMap(r =>
			r.status === 'rejected' ? [toCollectionScopeFailure(failureScope, r.reason)] : [],
		);
		return {
			selection: {
				types: results.map((r, i) => (r.status === 'fulfilled' ? r.value : { name: types[i] })),
				...(failures.length ? { metadata: { completeness: 'partial' as const, failures: failures } } : {}),
			},
			types: statesByType,
		};
	}

	private async classifyAzureIssueStates(
		issues: readonly AzureClassifiableIssue[],
		tokenWithInfo: TokenWithInfo,
		namespace: string,
		project: string,
		options: { isPAT?: boolean; baseUrl?: string } | undefined,
		snapshot?: AzureWorkItemStatesSnapshot['types'],
	): Promise<void> {
		const scope = this.azureStatesScope(tokenWithInfo, namespace, project, options);
		const snapshotTypes = new Map(snapshot);
		const types = [
			...new Set(issues.flatMap(i => (i.state?.name && i.type && !snapshotTypes.has(i.type) ? [i.type] : []))),
		];
		const results = await mapSettledBounded(
			types,
			providerFanOutConcurrency,
			async type => [type, await this.getAzureTypeStates(tokenWithInfo, scope, type)] as const,
		);
		const statesByType = new Map([
			...snapshotTypes,
			...results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : [])),
		]);
		let categoryError: Error | undefined;
		for (const issue of issues) {
			const states = issue.type ? statesByType.get(issue.type) : undefined;
			if (states == null || issue.state == null) continue;

			try {
				issue.state = {
					...issue.state,
					category: azureIssueStateCategory(resolveAzureWorkItemStateCategory(states, issue.state.name)),
				};
			} catch (ex) {
				categoryError ??= toError(ex);
			}
		}
		const failure = results.find(r => r.status === 'rejected');
		if (failure?.status === 'rejected') throw failure.reason;
		if (categoryError != null) throw categoryError;
	}

	async getIssuesForProject(
		tokenOptInfo: TokenWithInfo,
		project: string,
		resourceId: string,
		options?: GetIssuesOptions,
	): Promise<ProviderIssue[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForProjectFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getIssuesForProjectFn?.(
				{
					projectKey: project,
					resourceId: resourceId,
					...options,
					includeTransitions: jiraListIncludeTransitions,
				},
				{ token: token },
			);

			return result?.data;
		} catch (e) {
			return this.handleProviderError<ProviderIssue[] | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * Single page of {@link getIssuesForProject} that preserves the SDK's `pageInfo` so a caller can drain
	 * every page (the plain {@link getIssuesForProject} discards it, silently capping at the first page).
	 * `nextCursor` is the raw provider cursor (Jira offset / nextPageToken) fed back verbatim as `options.cursor`.
	 */
	async getIssuesForProjectPaged(
		tokenOptInfo: TokenWithInfo,
		project: string,
		resourceId: string,
		options?: GetIssuesOptions,
	): Promise<JiraIssuePage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForProjectFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getIssuesForProjectFn?.(
				{
					projectKey: project,
					resourceId: resourceId,
					...options,
					includeTransitions: jiraListIncludeTransitions,
				},
				{ token: token },
			);
			return toJiraIssuePage(result);
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	// Jira Server reads. Every one of them is addressed by `baseUrl` — the connection's own host — rather than
	// by a resource id: a self-hosted instance IS the resource, and routing by anything else would send one
	// host's token to another. `baseUrl` is therefore required, not optional, on all of them.
	async getJiraServerCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerCurrentUserFn',
		);

		try {
			const result = await provider.getJiraServerCurrentUserFn?.({
				token: tokenWithInfo.accessToken,
				baseUrl: baseUrl,
			});
			return result?.data;
		} catch (e) {
			return this.handleProviderError<ProviderAccount | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * Jira Server's project list, which is a single unpaged `/rest/api/2/project` read rather than Cloud's
	 * paged `project/search`, so there is no cursor to thread and the result is always the complete set.
	 */
	async getJiraServerProjects(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
	): Promise<ProviderJiraServerProject[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerProjectsFn',
		);

		try {
			const result = await provider.getJiraServerProjectsFn?.({
				token: tokenWithInfo.accessToken,
				baseUrl: baseUrl,
			});
			return result?.data;
		} catch (e) {
			return this.handleProviderError<ProviderJiraServerProject[] | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * One page of a Jira Server project's issues, preserving the SDK's `pageInfo` so the integration can drain
	 * every page — the same contract as {@link getIssuesForProjectPaged} on Cloud.
	 */
	async getJiraServerIssuesForProjectPaged(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
		projectKey: string,
		options?: GetIssuesOptions,
	): Promise<JiraIssuePage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerIssuesForProjectFn',
		);

		try {
			const result = await provider.getJiraServerIssuesForProjectFn?.(
				{ projectKey: projectKey, ...options, includeTransitions: jiraListIncludeTransitions },
				{ token: tokenWithInfo.accessToken, baseUrl: baseUrl },
			);
			return toJiraIssuePage(result);
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	/**
	 * Single page of one issue search across several projects of a Jira Server instance — the contract of
	 * {@link getIssuesForProjectsPaged} on Cloud: the page and its cursor are global to the project set, and at
	 * most `JIRA_MAX_PROJECT_KEYS_PER_REQUEST` keys are accepted per call.
	 */
	async getJiraServerIssuesForProjectsPaged(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
		projectKeys: string[],
		options?: GetIssuesOptions,
	): Promise<JiraIssuePage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerIssuesForProjectsFn',
		);

		try {
			const result = await provider.getJiraServerIssuesForProjectsFn?.(
				{ projectKeys: projectKeys, ...options, includeTransitions: jiraListIncludeTransitions },
				{ token: tokenWithInfo.accessToken, baseUrl: baseUrl },
			);
			return toJiraIssuePage(result);
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getJiraServerIssue(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
		number: string,
	): Promise<ProviderIssue | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerIssueFn',
		);

		try {
			const result = await provider.getJiraServerIssueFn?.(
				{ number: number },
				{ token: tokenWithInfo.accessToken, baseUrl: baseUrl },
			);
			return result?.data;
		} catch (e) {
			// A key that names no issue is a lookup MISS, not a failure: both callers
			// (`getProviderLinkedIssueOrPullRequest`, `getProviderIssue`) read an autolink or a stored
			// reference that may simply be gone, and translating it would surface a `RequestNotFoundError`
			// where Jira Cloud's `getJiraIssueByKey` and the generic `getIssue` both return undefined.
			if (isProviderIssueNotFoundError(tokenWithInfo.providerId, e)) return undefined;

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}
	}

	/** The account-wide read: every issue related to the current user on this instance, no project needed. */
	async getJiraServerIssuesForCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesSelfManagedHostIntegrationId.JiraServer>,
		baseUrl: string,
		options?: { cursor?: string; states?: GitIssueState[]; sort?: IssueSorting },
	): Promise<JiraIssuePage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getJiraServerIssuesForCurrentUserFn',
		);

		try {
			const result = await provider.getJiraServerIssuesForCurrentUserFn?.(
				{
					cursor: options?.cursor,
					states: options?.states,
					sort: options?.sort,
					includeTransitions: jiraListIncludeTransitions,
				},
				{ token: tokenWithInfo.accessToken, baseUrl: baseUrl },
			);
			return toJiraIssuePage(result);
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	/**
	 * Single page of one issue search across several projects of the same Jira site. The page, its cursor and
	 * `hasMore` are global to the whole project set, not per project; at most `JIRA_MAX_PROJECT_KEYS_PER_REQUEST`
	 * keys are accepted per call (the SDK throws past it), so the caller chunks.
	 */
	async getIssuesForProjectsPaged(
		tokenOptInfo: TokenWithInfo,
		projectKeys: string[],
		resourceId: string,
		options?: GetIssuesOptions,
	): Promise<JiraIssuePage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForProjectsFn',
		);
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getIssuesForProjectsFn?.(
				{
					projectKeys: projectKeys,
					resourceId: resourceId,
					...options,
					includeTransitions: jiraListIncludeTransitions,
				},
				{ token: token },
			);
			return toJiraIssuePage(result);
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getTrelloCard(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Trello>,
		appKey: string,
		cardId: string,
		options?: { trelloBoardListsById?: Record<string, { name: string }> },
	): Promise<ProviderIssue | undefined> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);

		try {
			const result = await this.request<TrelloCardResponse>({
				url: `${trelloBaseUrl}/1/cards/${encodeURIComponent(cardId)}?members=true`,
				headers: getTrelloAuthHeaders(appKey, tokenWithInfo.accessToken),
			});

			return fromTrelloCard(result.body, options?.trelloBoardListsById ?? {});
		} catch (e) {
			try {
				return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
			} catch (ex) {
				if (RequestNotFoundError.is(ex)) return undefined;
				throw ex;
			}
		}
	}

	// Trello reads. The Trello client is keyed by an `appKey` (the Trello app key from the cloud token exchange)
	// paired with the OAuth token, so each wrapper threads `appKey` through alongside `tokenWithInfo`.
	async getTrelloCurrentUser(
		tokenOptInfo: TokenWithInfo,
		appKey: string,
	): Promise<
		{ id: string; name: string; email: string; username: string; url: string; avatarUrl: string | null } | undefined
	> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getTrelloCurrentUserFn',
		);
		try {
			const result = await provider.getTrelloCurrentUserFn?.(
				{ appKey: appKey },
				{ token: tokenWithInfo.accessToken },
			);
			return result?.data;
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getTrelloBoardsForCurrentUser(
		tokenOptInfo: TokenWithInfo,
		appKey: string,
	): Promise<TrelloBoard[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getTrelloBoardsForCurrentUserFn',
		);
		try {
			const result = await provider.getTrelloBoardsForCurrentUserFn?.(
				{ appKey: appKey },
				{ token: tokenWithInfo.accessToken },
			);
			return result?.data;
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getTrelloListsForBoard(
		tokenOptInfo: TokenWithInfo,
		appKey: string,
		boardId: string,
	): Promise<TrelloList[] | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getTrelloListsForBoardFn',
		);
		try {
			const result = await provider.getTrelloListsForBoardFn?.(
				{ appKey: appKey, boardId: boardId },
				{ token: tokenWithInfo.accessToken },
			);
			return result?.data;
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getTrelloIssuesForBoard(
		tokenOptInfo: TokenWithInfo,
		appKey: string,
		boardId: string,
		options?: {
			assigneeLogins?: string[];
			trelloBoardListsById?: Record<string, { name: string }>;
			/** See {@link GetIssuesOptions.sort}. Trello expresses only `updated`, in either direction. */
			sort?: IssueSorting;
		},
	): Promise<ProviderApiCollectionResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getTrelloIssuesForBoardFn',
		);
		try {
			const result = await provider.getTrelloIssuesForBoardFn?.(
				{ appKey: appKey, boardId: boardId, ...options },
				{ token: tokenWithInfo.accessToken },
			);
			// Trello's search caps results and reports the cap through `metadata.completeness` (never a cursor).
			// Preserve it so the integration can signal a terminal truncation rather than a fake next page.
			return { values: result?.data ?? [], metadata: result?.metadata };
		} catch (e) {
			return this.handleProviderError<ProviderApiCollectionResult<ProviderIssue>>(tokenWithInfo, e);
		}
	}

	async getIssuesForResourceForCurrentUser(
		tokenOptInfo: TokenWithInfo,
		resourceId: string,
		options?: {
			cursor?: string;
			/**
			 * See {@link GetIssuesOptions.sort}. Forwarded for the same reason as every sibling issue read, even
			 * though nothing reaches this one with a sort today: `IssuesIntegration.searchProviderMyIssues` is the
			 * only caller and takes no options. A wrapper that accepted the SDK's input and silently dropped one
			 * field of it would give whoever adds that option no ordering and no error.
			 */
			sort?: IssueSorting;
			/** Omitted reads open issues (`statusCategory != Done`). */
			states?: GitIssueState[];
			isPAT?: boolean;
			baseUrl?: string;
		},
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getIssuesForResourceForCurrentUserFn',
		);

		return this.getPagedResult<ProviderIssue>(
			{
				resourceId: resourceId,
				states: options?.states,
				sort: options?.sort,
				includeTransitions: jiraListIncludeTransitions,
			},
			provider.getIssuesForResourceForCurrentUserFn,
			tokenWithInfo,
			options?.cursor,
			options?.isPAT,
			options?.baseUrl,
		);
	}

	async getJiraIssueByKey(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Jira>,
		resourceId: string,
		resourceUrl: string,
		key: string,
	): Promise<ProviderIssue | undefined> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);

		try {
			return await requestJiraIssueByKey(this.request, tokenWithInfo.accessToken, resourceId, resourceUrl, key);
		} catch (e) {
			if (isProviderIssueNotFoundError(tokenWithInfo.providerId, e)) return undefined;

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}
	}

	/**
	 * The change state of up to `jiraBulkFetchMaxKeys` issues of one Jira Cloud site, in one bulk fetch. Unlike
	 * {@link getJiraIssueByKey}, a 404 is a failure: it names a wrong site or endpoint, never an absent issue.
	 */
	async getJiraIssuesEtagFields(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Jira>,
		resourceId: string,
		keys: readonly string[],
	): Promise<{ issues: JiraIssueEtagResponse[]; errorCount: number }> {
		const { tokenWithInfo } = await this.ensureProviderToken(tokenOptInfo);

		try {
			return await requestJiraIssuesEtagFields(this.request, tokenWithInfo.accessToken, resourceId, keys);
		} catch (e) {
			return this.handleProviderError<{ issues: JiraIssueEtagResponse[]; errorCount: number }>(tokenWithInfo, e);
		}
	}

	async getIssue(
		tokenOptInfo: TokenWithInfo,
		input: { resourceId: string; number: string } | { namespace: string; name: string; number: string },
		options?: { isPAT?: boolean; baseUrl?: string },
	): Promise<ProviderIssue | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getIssueFn');
		const token = tokenWithInfo.accessToken;

		try {
			const result = await provider.getIssueFn?.(input, {
				token: token,
				isPAT: options?.isPAT,
				baseUrl: options?.baseUrl,
			});

			return result?.data;
		} catch (e) {
			if (isProviderIssueNotFoundError(tokenWithInfo.providerId, e)) return undefined;

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}
	}

	// Asana reads. Every list read is cursor-paged (Asana's `offset` token) and returns one page per call: follow
	// `paging.cursor`. A task list needs a project or a workspace, so neither read is account-wide on its own.
	async getAsanaCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
	): Promise<ProviderAccount | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAsanaCurrentUserFn',
		);
		try {
			return (await provider.getAsanaCurrentUserFn?.({ token: tokenWithInfo.accessToken }))?.data;
		} catch (e) {
			return this.handleProviderError(tokenWithInfo, e);
		}
	}

	async getAsanaWorkspacesForCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		options?: { cursor?: string },
	): Promise<ProviderApiPagedResult<ProviderAsanaWorkspace>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAsanaWorkspacesForCurrentUserFn',
		);
		return this.getPagedResult<ProviderAsanaWorkspace>(
			{},
			provider.getAsanaWorkspacesForCurrentUserFn,
			tokenWithInfo,
			options?.cursor,
		);
	}

	/** The workspace's unarchived projects. */
	async getAsanaProjectsForWorkspace(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		workspaceId: string,
		options?: { cursor?: string },
	): Promise<ProviderApiPagedResult<ProviderAsanaProject>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAsanaProjectsForWorkspaceFn',
		);
		return this.getPagedResult<ProviderAsanaProject>(
			{ workspaceId: workspaceId },
			provider.getAsanaProjectsForWorkspaceFn,
			tokenWithInfo,
			options?.cursor,
		);
	}

	/** One task by its gid, or `undefined` when Asana has no such task. */
	async getAsanaIssue(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		taskId: string,
	): Promise<ProviderIssue | undefined> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(tokenOptInfo, 'getAsanaIssueFn');
		try {
			return (await provider.getAsanaIssueFn?.({ number: taskId }, { token: tokenWithInfo.accessToken }))?.data;
		} catch (e) {
			if (isProviderIssueNotFoundError(tokenWithInfo.providerId, e)) return undefined;

			return this.handleProviderError<ProviderIssue | undefined>(tokenWithInfo, e);
		}
	}

	async searchAsanaIssuesForWorkspace(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		input: ProviderAsanaIssueSearchInput,
	): Promise<ProviderAsanaIssueSearchPage> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'searchAsanaIssuesForWorkspaceFn',
		);
		try {
			return await provider.searchAsanaIssuesForWorkspaceFn!(input, { token: tokenWithInfo.accessToken });
		} catch (e) {
			return this.handleProviderError<ProviderAsanaIssueSearchPage>(tokenWithInfo, e);
		}
	}

	async getAsanaIssuesForProject(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		projectId: string,
		options?: AsanaTaskPageOptions,
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAsanaIssuesForProjectFn',
		);
		return this.getPagedResult<ProviderIssue>(
			{ projectId: projectId, states: options?.states, sort: options?.sort },
			provider.getAsanaIssuesForProjectFn,
			tokenWithInfo,
			options?.cursor,
		);
	}

	/** The tasks assigned to the current user in one workspace; Asana requires the workspace. */
	async getAsanaIssuesForCurrentUser(
		tokenOptInfo: TokenWithInfo<IssuesCloudHostIntegrationId.Asana>,
		workspaceId: string,
		options?: AsanaTaskPageOptions,
	): Promise<ProviderApiPagedResult<ProviderIssue>> {
		const { provider, tokenWithInfo } = await this.ensureProviderTokenAndFunction(
			tokenOptInfo,
			'getAsanaIssuesForCurrentUserFn',
		);
		return this.getPagedResult<ProviderIssue>(
			{ workspaceId: workspaceId, states: options?.states, sort: options?.sort },
			provider.getAsanaIssuesForCurrentUserFn,
			tokenWithInfo,
			options?.cursor,
		);
	}
}
