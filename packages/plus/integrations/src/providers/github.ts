import type {
	GitHubIssueRelationshipOptions,
	GitHubPrepareIssueCommentResult,
	GitHubPreparePullRequestCommentResult,
} from '@gitkraken/provider-apis/providers';
import { aliasedQueryChunkSize } from '@gitlens/git-github/api/aliasedQuery.js';
import type { GitHubApi } from '@gitlens/git-github/api/github.js';
import type { ReadIssueClone } from '@gitlens/git-github/api/issueClone.js';
import type { GitHubIssueTemplatesResult } from '@gitlens/git-github/api/issueTemplates.js';
import type { GitHubIssueMutation, IssueWriteResult } from '@gitlens/git-github/api/issueWrites.js';
import { issueWriteFailure, isValidGitHubIssueMutation } from '@gitlens/git-github/api/issueWrites.js';
import type { GitHubPullRequestActivityTarget } from '@gitlens/git-github/api/pullRequestActivity.js';
import { decodePullRequestActivityCursor } from '@gitlens/git-github/api/pullRequestActivity.js';
import type { GitHubPullRequestProjectTarget } from '@gitlens/git-github/api/pullRequestProjects.js';
import type {
	GitHubPullRequestReviewRequestOptionsQuery,
	GitHubPullRequestReviewRequestWrite,
	PullRequestReviewRequestOptionsResult,
	PullRequestReviewRequestsResult,
	PullRequestReviewRequestWriteResult,
} from '@gitlens/git-github/api/pullRequestReviewRequests.js';
import type {
	GitHubPullRequestDiff,
	GitHubPullRequestReviewWrite,
	PullRequestDiffResult,
	PullRequestReviewsResult,
	PullRequestReviewWriteResult,
} from '@gitlens/git-github/api/pullRequestReviews.js';
import { gitHubPullRequestRelationshipQualifiers } from '@gitlens/git-github/api/pullRequestSearchQuery.js';
import type {
	GitHubPullRequestCreateTarget,
	GitHubPullRequestWrite,
	GitHubPullRequestWriteTarget,
	GitHubPullRequestWriteTargetQuery,
	PullRequestCreateCapabilityResult,
	PullRequestWriteFailure,
	PullRequestWriteResult,
	PullRequestWriteTargetResult,
} from '@gitlens/git-github/api/pullRequestWrites.js';
import { pullRequestWriteFailure } from '@gitlens/git-github/api/pullRequestWrites.js';
import type { GitHubTokenInfo } from '@gitlens/git-github/api/token.js';
import type { GitHubCheckRunRef, GitHubIssueEtagNode, GitHubPullRequestEtagNode } from '@gitlens/git-github/models.js';
import {
	countGitHubStackMergedLayers,
	decodeGitHubCheckRunId,
	fromGitHubCheckContextState,
	fromGitHubIssueOrPullRequestState,
	fromGitHubMergeQueueEntryState,
	fromGitHubMergeQueueRemoval,
	fromGitHubPullRequestMergeableState,
	fromGitHubPullRequestReviewDecision,
	fromGitHubPullRequestStatusCheckRollupState,
	toGitHubCheckRunId,
} from '@gitlens/git-github/models.js';
import type { Account, UnidentifiedAuthor } from '@gitlens/git/models/author.js';
import type { DefaultBranch } from '@gitlens/git/models/defaultBranch.js';
import type { Issue, IssueSearchCriteria, IssueShape } from '@gitlens/git/models/issue.js';
import type { IssueOrPullRequest } from '@gitlens/git/models/issueOrPullRequest.js';
import type {
	PullRequest,
	PullRequestCheckLog,
	PullRequestMergeMethod,
	PullRequestMergeQueueActionResult,
	PullRequestMergeQueueEntry,
	PullRequestSearchCriteria,
	PullRequestShape,
	PullRequestStackInfo,
	PullRequestStackLayer,
	PullRequestStackLayers,
	PullRequestState,
	PullRequestStateFilter,
} from '@gitlens/git/models/pullRequest.js';
import type { PullRequestActivityPage } from '@gitlens/git/models/pullRequestActivity.js';
import type { RepositoryMetadata } from '@gitlens/git/models/repositoryMetadata.js';
import type { RepositoryDescriptor } from '@gitlens/git/models/resourceDescriptor.js';
import { getGitHubNoReplyAddressParts } from '@gitlens/git/remotes/github.js';
import type { PullRequestUrlIdentity } from '@gitlens/git/utils/pullRequest.utils.js';
import { parseGitRemoteUrl } from '@gitlens/git/utils/remote.utils.js';
import { chunk } from '@gitlens/utils/array.js';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { uuid } from '@gitlens/utils/crypto.js';
import type { Emitter } from '@gitlens/utils/event.js';
import { batch, mapBounded, mapSettledBounded } from '@gitlens/utils/promise.js';
import type { IntegrationAuthenticationProviderDescriptor } from '../authentication/integrationAuthenticationProvider.js';
import type { IntegrationAuthenticationService } from '../authentication/integrationAuthenticationService.js';
import type { ProviderAuthenticationSession, RelationshipSessionGuard } from '../authentication/models.js';
import { getSessionIdentity, isSameAuthenticationSession, toTokenWithInfo } from '../authentication/models.js';
import { ObservedAuthenticationProvider } from '../authentication/observedAuthenticationProvider.js';
import type { ProviderRefusal } from '../collectionMetadata.js';
import { toCollectionScopeFailure } from '../collectionMetadata.js';
import { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IntegrationServiceContext } from '../context.js';
import { AuthenticationError, IntegrationReadUnavailableError, RequestNotFoundError } from '../errors.js';
import type { IntegrationConnectionChangeEvent } from '../integrationService.js';
import type { PullRequestActivityCoordinate, PullRequestCheckLogCoordinate } from '../models/gitHostIntegration.js';
import { GitHostIntegration } from '../models/gitHostIntegration.js';
import type {
	ProviderIssueSearchPage,
	ProviderPullRequestCount,
	ProviderPullRequestSearchPage,
	SearchMyIssuesOptions,
} from '../models/integration.js';
import type {
	CaptureRelationshipCurrency,
	ClosingReferencesOptions,
	ClosingReferencesResult,
	ClosingReferenceWriteOptions,
	ClosingReferenceWriteResult,
	IssueActivityOptions,
	IssueActivityResult,
	IssueArtifactOptions,
	IssueArtifactPrepareOptions,
	IssueArtifactPrepareResult,
	IssueArtifactResult,
	IssueArtifactsOptions,
	IssueArtifactsResult,
	IssueArtifactWriteOptions,
	IssueArtifactWriteResult,
	IssueCommentFailure,
	IssueCommentModerationOptions,
	IssueCommentModerationPrepareOptions,
	IssueCommentModerationPrepareResult,
	IssueCommentModerationResult,
	IssueCommentModerationWriteOptions,
	IssueCommentModerationWriteResult,
	IssueCommentOptions,
	IssueCommentPrepareOptions,
	IssueCommentPrepareResult,
	IssueCommentResult,
	IssueCommentsOptions,
	IssueCommentsResult,
	IssueCommentWriteOptions,
	IssueCommentWriteResult,
	IssueConversationOptions,
	IssueConversationPrepareOptions,
	IssueConversationPrepareResult,
	IssueConversationResult,
	IssueConversationWriteOptions,
	IssueConversationWriteResult,
	IssueLinksOptions,
	IssueLinksResult,
	IssueLinkWriteOptions,
	IssueLinkWriteResult,
	IssueNotificationPrepareOptions,
	IssueNotificationPrepareResult,
	IssueNotificationsOptions,
	IssueNotificationsResult,
	IssueNotificationWriteOptions,
	IssueNotificationWriteResult,
	IssueParticipantsOptions,
	IssueParticipantsResult,
	IssueReactionPrepareOptions,
	IssueReactionPrepareResult,
	IssueReactionsOptions,
	IssueReactionsResult,
	IssueReactionWriteOptions,
	IssueReactionWriteResult,
	IssueRelationshipConnection,
	IssueRelationshipFailure,
	IssueRelationshipsOptions,
	IssueRelationshipsResult,
	IssueRelationshipWriteOptions,
	IssueRelationshipWriteResult,
	IssueSubscriptionOptions,
	IssueSubscriptionPrepareOptions,
	IssueSubscriptionPrepareResult,
	IssueSubscriptionResult,
	IssueSubscriptionWriteOptions,
	IssueSubscriptionWriteResult,
	IssueTransferOptions,
	IssueTransferPrepareOptions,
	IssueTransferPrepareResult,
	IssueTransferResolveOptions,
	IssueTransferResolveResult,
	IssueTransferResult,
	IssueTransferWriteOptions,
	IssueTransferWriteResult,
	LinkedBranchesOptions,
	LinkedBranchesResult,
	LinkedBranchPrepareOptions,
	LinkedBranchPrepareResult,
	LinkedBranchWriteOptions,
	LinkedBranchWriteResult,
	PullRequestCommentOptions,
	PullRequestCommentPrepareOptions,
	PullRequestCommentPrepareResult,
	PullRequestCommentResult,
	PullRequestCommentsOptions,
	PullRequestCommentsResult,
	PullRequestCommentWriteOptions,
	PullRequestCommentWriteResult,
	PullRequestConversationOptions,
	PullRequestConversationPrepareOptions,
	PullRequestConversationPrepareResult,
	PullRequestConversationResult,
	PullRequestConversationWriteOptions,
	PullRequestConversationWriteResult,
	PullRequestNotificationOptions,
	PullRequestNotificationPrepareOptions,
	PullRequestNotificationPrepareResult,
	PullRequestNotificationResult,
	PullRequestNotificationWriteOptions,
	PullRequestNotificationWriteResult,
	PullRequestReactionPrepareOptions,
	PullRequestReactionPrepareResult,
	PullRequestReactionsOptions,
	PullRequestReactionsResult,
	PullRequestReactionWriteOptions,
	PullRequestReactionWriteResult,
} from '../models/issueRelationships.js';
import type {
	IntegrationCacheDescriptor,
	SearchMyPullRequestsOptions,
	SearchPullRequestsOptions,
} from '../models/publicIntegration.js';
import type {
	IssueEtagFields,
	IssueEtagInclude,
	PullRequestEtagFields,
	PullRequestEtagInclude,
} from '../reads/etag.js';
import { pullRequestCheckRunsEtag } from '../reads/etag.js';
import type { ProviderWarningCause } from '../results.js';
import { areDomainsOnSameHostname, isWebRemoteScheme, matchesInstallationOrigin } from '../utils/domain.utils.js';
import { getGitHubEnterpriseWriteOrigin } from '../utils/integration.utils.js';
import type { GitHubIntegrationIds } from './github/github.utils.js';
import { getGitHubPullRequestIdentityFromMaybeUrl } from './github/github.utils.js';
import { GitHubIssueAssignees } from './github/issueAssignees.js';
import { GitHubIssueFields } from './github/issueFields.js';
import { GitHubIssueLabels } from './github/issueLabels.js';
import { GitHubIssueMilestones } from './github/issueMilestones.js';
import { GitHubIssueProjects } from './github/issueProjects.js';
import { toIssueSelectionFailure } from './github/issueSelection.js';
import { GitHubIssueStatuses } from './github/issueStatuses.js';
import { GitHubIssueTypes } from './github/issueTypes.js';
import type { MetadataApi } from './github/pullRequestMetadata.js';
import { providersMetadata } from './metadata.js';
import type {
	ProviderApiPagedResult,
	ProviderHierarchyResult,
	ProviderOrganization,
	ProviderRepoInput,
	ProviderRepository,
} from './models.js';
import { getProviderPullRequestIdentity, IssueFilter, PullRequestFilter, stampNativePullRequest } from './models.js';
import type { ProvidersApi } from './providersApi.js';
import { providerFanOutConcurrency, resolveBranchPullRequests } from './utils/providerPaging.js';

type GitHubPullRequestFacetCursor = Record<string, string>;
type CommentPreparation = GitHubPrepareIssueCommentResult | GitHubPreparePullRequestCommentResult;
type ViewerIssueResult =
	| IssueNotificationsResult
	| IssueNotificationPrepareResult
	| IssueNotificationWriteResult
	| IssueCommentModerationResult
	| IssueCommentModerationPrepareResult
	| IssueCommentModerationWriteResult
	| IssueConversationResult
	| IssueConversationPrepareResult
	| IssueConversationWriteResult
	| IssueTransferResult
	| IssueTransferPrepareResult
	| IssueTransferWriteResult
	| PullRequestReactionsResult
	| PullRequestReactionPrepareResult
	| PullRequestReactionWriteResult
	| PullRequestConversationResult
	| PullRequestConversationPrepareResult
	| PullRequestConversationWriteResult
	| PullRequestNotificationResult
	| PullRequestNotificationPrepareResult
	| PullRequestNotificationWriteResult
	| IssueSubscriptionResult
	| IssueSubscriptionPrepareResult
	| IssueSubscriptionWriteResult;

type PullRequestSessionResult = { ok: true } | { ok: false; reason: string };
type PullRequestWriteRun<T> = (
	api: GitHubApi,
	token: GitHubTokenInfo,
	options: { baseUrl?: string; onUnauthorized: () => void; isSessionCurrent: () => Promise<boolean> },
) => Promise<T>;

function toPullRequestFacetCursor(value: unknown): GitHubPullRequestFacetCursor {
	if (value == null || typeof value !== 'object' || Array.isArray(value)) return {};

	return Object.fromEntries(
		Object.entries(value).filter(
			([key, cursor]) => key.length !== 0 && typeof cursor === 'string' && cursor.length !== 0,
		),
	);
}

function parsePullRequestFacetCursor(cursor: string | undefined): GitHubPullRequestFacetCursor {
	if (!cursor) return {};

	try {
		const parsed = JSON.parse(cursor) as unknown;
		if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed) && 'cursors' in parsed) {
			const wrapped = parsed as { type?: unknown; cursors?: unknown };
			if (wrapped.type === 'cursor') {
				return toPullRequestFacetCursor(wrapped.cursors);
			}
		}

		return toPullRequestFacetCursor(parsed);
	} catch {
		return {};
	}
}

const metadata = providersMetadata[GitCloudHostIntegrationId.GitHub];
const authProvider: IntegrationAuthenticationProviderDescriptor = Object.freeze({
	id: metadata.id,
	scopes: metadata.scopes,
});

const cloudEnterpriseMetadata = providersMetadata[GitSelfManagedHostIntegrationId.CloudGitHubEnterprise];
const cloudEnterpriseAuthProvider: IntegrationAuthenticationProviderDescriptor = Object.freeze({
	id: cloudEnterpriseMetadata.id,
	scopes: cloudEnterpriseMetadata.scopes,
});

export type GitHubRepositoryDescriptor = RepositoryDescriptor;

/** How many per-login SSH signing-key lookups to run concurrently, to avoid a request burst that trips rate limiting. */
const sshSigningKeyResolveBatchSize = 10;

// One aliased document costs about the same as a single read up to 25 targets; past that, latency climbs.
const pullRequestsBatchChunkSize = 25;

/**
 * How many coordinates go into one aliased issue request.
 *
 * Measured rather than inherited from `issueCountChunkSize`, since that one rests on a zero-node selection and
 * this carries the full issue projection per alias. Against the live API on all-resolving coordinates: 10 took
 * 875ms, 25 took 890ms — so up to 25 is effectively free — 50 took 1.3s, and 75 took 2.7s. No complexity refusal
 * appeared up to 100.
 *
 * 25 is where latency is still flat, with room before it degrades. It also puts any realistic correlation batch
 * in ONE request, which is the whole point of the read.
 */
const issuesBatchChunkSize = 25;

/**
 * Runs an aliased batch read over `items` in chunks of `chunkSize`, with bounded concurrency, converting each
 * fulfilled slot with `map`. Settled per target throughout: a chunk that throws rejects only its own slots, and a
 * slot whose conversion throws rejects only itself, so one bad row never takes its chunk's siblings down with it.
 */
async function readChunked<T, V, R>(
	items: readonly T[],
	chunkSize: number,
	read: (chunk: T[]) => Promise<PromiseSettledResult<V>[]>,
	map: (value: V) => R,
): Promise<PromiseSettledResult<R>[]> {
	const settledChunks = await mapBounded(
		chunk([...items], chunkSize),
		providerFanOutConcurrency,
		async (chunkItems): Promise<PromiseSettledResult<R>[]> => {
			let slots: PromiseSettledResult<V>[];
			try {
				slots = await read(chunkItems);
			} catch (ex) {
				return chunkItems.map(() => ({ status: 'rejected', reason: ex }));
			}

			return slots.map((slot): PromiseSettledResult<R> => {
				if (slot.status === 'rejected') return slot;

				try {
					return { status: 'fulfilled', value: map(slot.value) };
				} catch (ex) {
					return { status: 'rejected', reason: ex };
				}
			});
		},
	);
	return settledChunks.flat();
}

/**
 * A cheap etag read's pull request, as the fields its full row's etag reads, through `fromGitHubPullRequest`'s own
 * conversions, so a cheap check and a full read of the same pull request compute the same etag.
 */
function toPullRequestEtagFields(
	node: GitHubPullRequestEtagNode,
	etagIncludes: readonly PullRequestEtagInclude[],
): PullRequestEtagFields {
	const fields: PullRequestEtagFields = {
		state: fromGitHubIssueOrPullRequestState(node.state),
		isDraft: node.isDraft,
		updatedDate: new Date(node.updatedAt),
		headSha: node.headRefOid,
	};

	if (node.mergeQueueEntry != null) {
		fields.mergeQueue = {
			state: fromGitHubMergeQueueEntryState(node.mergeQueueEntry.state),
			enqueuedAt: new Date(node.mergeQueueEntry.enqueuedAt),
		};
	}

	const mergeQueueRemoval = fromGitHubMergeQueueRemoval(node.mergeQueueEvents);
	if (mergeQueueRemoval != null) {
		fields.mergeQueueRemovedAt = mergeQueueRemoval.removedAt;
	}

	// Only the merge-queue selection carries it, and only its presence is read, never its value.
	if (node.isMergeQueueEnabled != null) {
		fields.mergeQueueRead = true;
	}

	if (etagIncludes.includes('mergeable')) {
		fields.mergeableState =
			node.mergeable != null ? fromGitHubPullRequestMergeableState(node.mergeable) : undefined;
	}

	if (etagIncludes.includes('reviewDecision')) {
		// GitHub's `null` (the repository requires no review) is no decision, even while a review is requested.
		fields.reviewDecision =
			node.reviewDecision != null ? fromGitHubPullRequestReviewDecision(node.reviewDecision) : undefined;
	}

	if (etagIncludes.includes('checks')) {
		fields.statusCheckRollupState = fromGitHubPullRequestStatusCheckRollupState(
			node.commits?.nodes?.[0]?.commit.statusCheckRollup?.state,
		);
	}

	if (node.checkRuns != null) {
		fields.checkRuns = pullRequestCheckRunsEtag(
			node.checkRuns.contexts.flatMap(context => {
				const state = fromGitHubCheckContextState(context);
				return state != null && context != null ? [{ ...state, id: toGitHubCheckRunId(context) }] : [];
			}),
			node.checkRuns.truncated,
		);
	}

	const stackMergedLayers = countGitHubStackMergedLayers(node.stack);
	if (stackMergedLayers != null) {
		fields.stackMergedLayers = stackMergedLayers;
	}

	return fields;
}

/** A cheap etag read's issue, as the fields its full row's etag reads, through `fromGitHubIssue`'s own conversions. */
function toIssueEtagFields(node: GitHubIssueEtagNode, etagIncludes: readonly IssueEtagInclude[]): IssueEtagFields {
	const fields: IssueEtagFields = {
		state: fromGitHubIssueOrPullRequestState(node.state),
		updatedDate: new Date(node.updatedAt),
	};

	if (etagIncludes.includes('reactions')) {
		fields.thumbsUpCount = node.reactions?.totalCount;
	}

	return fields;
}

export type GitHubMetadataSession = {
	projects: GitHubIssueProjects;
	pullRequestProjects: GitHubIssueProjects<
		GitHubPullRequestWriteTarget,
		Extract<GitHubPullRequestProjectTarget, { ok: true }>
	>;
	metadata: Omit<MetadataApi, 'assignees' | 'labels'>;
	assignees: GitHubIssueAssignees;
	labels: GitHubIssueLabels;
	milestones: GitHubIssueMilestones;
};

abstract class GitHubIntegrationBase<ID extends GitHubIntegrationIds> extends GitHostIntegration<
	ID,
	GitHubRepositoryDescriptor
> {
	/**
	 * Base URL handed to `@gitkraken/provider-apis`, which derives BOTH the REST and the GraphQL endpoint from it
	 * by appending GitHub Enterprise's paths. Only a GHE instance base belongs here; cloud passes `undefined`,
	 * the sole value that selects the cloud endpoints (see the cloud subclass).
	 */
	protected abstract apiBaseUrlFor(session: ProviderAuthenticationSession): string | undefined;

	private readonly issueCredentials = new Map<
		string,
		{ proof: string; session: ProviderAuthenticationSession; guard: RelationshipSessionGuard }
	>();

	override dispose(): void {
		this.issueCredentials.clear();
		super.dispose();
	}

	getIssueRelationships(
		options: IssueRelationshipsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipsResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof, accountId) => {
				const result = await api.getIssueRelationships(options, credentials);
				if (!result.ok) return result;

				return {
					...result,
					connectionProof: proof,
					...(options.installationOrigin != null && {
						installationOrigin: options.installationOrigin,
						accountId: accountId,
					}),
				};
			},
			{ verifyAccount: options.installationOrigin != null },
		);
	}

	writeIssueRelationship(
		options: IssueRelationshipWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueRelationshipWriteResult> {
		return this.withRelationshipSession(
			options,
			true,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.writeIssueRelationship(options, credentials),
			{ verifyAccount: options.installationOrigin != null, expectedAccountId: options.expectedAccountId },
		);
	}

	getIssueComments(
		options: IssueCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentsResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueComments(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	getIssueComment(
		options: IssueCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueComment(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	prepareIssueComment(
		options: IssueCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentPrepareResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = this.checkCommentAuthor(await api.prepareIssueComment(options, credentials));
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writeIssueComment(
		options: IssueCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentWriteResult> {
		return this.withRelationshipSession(
			options,
			true,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => {
				const write = () => api.writeIssueComment(options, credentials);
				return this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && options.action === 'edit'
					? this.writeOwnedComment(
							api.prepareIssueComment({ ...options, commentId: options.comment.nodeId }, credentials),
							write,
						)
					: write();
			},
		);
	}

	getPullRequestComments(
		options: PullRequestCommentsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentsResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getPullRequestComments(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	getPullRequestComment(
		options: PullRequestCommentOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getPullRequestComment(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	preparePullRequestComment(
		options: PullRequestCommentPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentPrepareResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = this.checkCommentAuthor(await api.preparePullRequestComment(options, credentials));
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writePullRequestComment(
		options: PullRequestCommentWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestCommentWriteResult> {
		return this.withRelationshipSession(
			options,
			true,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => {
				const write = () => api.writePullRequestComment(options, credentials);
				return this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && options.action === 'edit'
					? this.writeOwnedComment(
							api.preparePullRequestComment(
								{ ...options, commentId: options.comment.nodeId },
								credentials,
							),
							write,
						)
					: write();
			},
		);
	}

	private checkCommentAuthor<T extends CommentPreparation>(result: T): T | IssueCommentFailure {
		if (
			this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise &&
			result.ok &&
			result.action === 'edit' &&
			!result.comment.viewerDidAuthor
		) {
			return { ok: false, reason: 'forbidden', detail: 'not-permitted' };
		}

		return result;
	}

	private async writeOwnedComment<T extends IssueCommentWriteResult | PullRequestCommentWriteResult>(
		prepare: Promise<CommentPreparation>,
		write: () => Promise<T>,
	): Promise<T | IssueCommentFailure> {
		const result = this.checkCommentAuthor(await prepare.catch((ex: unknown) => issueWriteFailure(ex)));
		return result.ok ? write() : { ...result, mutationDispatched: false, outcome: 'not-sent' };
	}

	protected async withSelectionSession<T extends { ok: true } | { ok: false; reason: string }>(
		options: IssueRelationshipConnection & { expectedLogin: string; installationOrigin?: string },
		isHostSessionCurrent: () => boolean,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		run: (session: {
			github: GitHubApi;
			providers: ProvidersApi;
			token: GitHubTokenInfo;
			proof: string;
			isCurrent: () => boolean;
			isSessionCurrent: () => Promise<boolean>;
			onUnauthorized: () => void;
			beforeDispatch: () => boolean;
		}) => Promise<T>,
	): Promise<T | Extract<IssueWriteResult, { ok: false }>> {
		const selected = await this.getIssueSession(options, isHostSessionCurrent);
		if (!selected.ok) return { ...selected, mutationDispatched: false };

		const { credential, isCurrent, isSessionCurrent } = selected;
		const disconnected = { ok: false, reason: 'no-connection', mutationDispatched: false } as const;
		const uncertain = { ok: false, reason: 'unknown' } as const;
		let dispatched = false;
		let unauthorized = false;
		const onUnauthorized = () => {
			unauthorized = true;
		};
		let result: T | Extract<IssueWriteResult, { ok: false }>;
		try {
			const github = await this.authenticationService.apis.github;
			if (github == null) return { ok: false, reason: 'unsupported', mutationDispatched: false };

			const providers = await this.getProvidersApi();
			if (!(await isSessionCurrent()) || !isCurrent()) return disconnected;

			captureCurrency?.(isCurrent);
			const mismatch = await this.checkIssueLogin(
				credential.session,
				options.expectedLogin,
				isCurrent,
				onUnauthorized,
			);
			if (mismatch != null) {
				result = { ok: false, reason: mismatch, mutationDispatched: false };
			} else if ((await isSessionCurrent()) && isCurrent()) {
				const token = toTokenWithInfo(this.id, credential.session);
				const beforeDispatch = () => {
					if (dispatched || !isCurrent()) return false;

					dispatched = true;
					return true;
				};
				result = await run({
					github: github,
					providers: providers,
					token: token,
					proof: credential.proof,
					isCurrent: isCurrent,
					isSessionCurrent: isSessionCurrent,
					onUnauthorized: onUnauthorized,
					beforeDispatch: beforeDispatch,
				});
			} else {
				return disconnected;
			}
		} catch (ex) {
			result = toIssueSelectionFailure(ex, dispatched, onUnauthorized);
		}

		if (!(await isSessionCurrent().catch(() => false)) || !isCurrent()) {
			return dispatched ? uncertain : disconnected;
		}
		if (unauthorized) {
			this.handleConnectionAuthenticationRejection(options.connectionId, true, credential.session.accessToken);
			if (!result.ok && result.reason === 'no-connection') return result;

			return dispatched ? uncertain : disconnected;
		}

		return result;
	}

	async withMetadataSession<T extends { ok: true } | { ok: false; reason: string }>(
		options: IssueRelationshipConnection & { expectedLogin: string; installationOrigin?: string },
		isHostSessionCurrent: () => boolean,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		run: (api: GitHubMetadataSession) => Promise<T>,
	): Promise<T | Extract<IssueWriteResult, { ok: false }>> {
		return this.withSelectionSession(
			options,
			isHostSessionCurrent,
			captureCurrency,
			({ github, providers, token, proof, isSessionCurrent, onUnauthorized, beforeDispatch }) => {
				const origin = options.installationOrigin;
				const projectApi = providers.getGitHubProjectApi(token.accessToken, beforeDispatch, origin);
				return run({
					projects: new GitHubIssueProjects(
						proof,
						isSessionCurrent,
						input => github.getIssueProjectTarget(this, token, input, onUnauthorized, origin),
						projectApi,
					),
					pullRequestProjects: new GitHubIssueProjects(
						proof,
						isSessionCurrent,
						(input: GitHubPullRequestWriteTarget) =>
							github.getPullRequestProjectTarget(this, token, input, onUnauthorized, origin),
						projectApi,
					),
					metadata: {
						proof: proof,
						current: isSessionCurrent,
						target: github.getPullRequestMetadataApi(this, token, onUnauthorized, beforeDispatch, origin),
						readLabels: (input, ids) =>
							github.getRepositoryLabels(this, token, input, ids, onUnauthorized, origin),
						milestones: input =>
							providers.getGitHubIssueChoices('milestones', token.accessToken, input, origin),
					},
					assignees: new GitHubIssueAssignees(
						proof,
						isSessionCurrent,
						(input, checkPermission) =>
							github.getIssueAssignees(this, token, input, checkPermission, onUnauthorized, origin),
						input => providers.getGitHubIssueAssignableUsers(token.accessToken, input, origin),
						(action, issueId, ids) =>
							providers.writeGitHubIssueSelection(
								'assignees',
								token.accessToken,
								action,
								issueId,
								ids,
								beforeDispatch,
								origin,
							),
					),
					milestones: new GitHubIssueMilestones(
						proof,
						isSessionCurrent,
						(input, ids, checkPermission) =>
							github.getIssueMilestone(this, token, input, ids, checkPermission, onUnauthorized, origin),
						input => providers.getGitHubIssueChoices('milestones', token.accessToken, input, origin),
						input =>
							providers.writeGitHubIssueMilestone(
								token.accessToken,
								input,
								input.milestone,
								beforeDispatch,
								origin,
							),
					),
					labels: new GitHubIssueLabels(
						proof,
						isSessionCurrent,
						(input, checkPermission) =>
							github.getIssueLabels(this, token, input, checkPermission, onUnauthorized, origin),
						input => providers.getGitHubIssueChoices('labels', token.accessToken, input, origin),
						(input, ids) => github.getRepositoryLabels(this, token, input, ids, onUnauthorized, origin),
						(action, issueId, ids) =>
							providers.writeGitHubIssueSelection(
								'labels',
								token.accessToken,
								action,
								issueId,
								ids,
								beforeDispatch,
								origin,
							),
					),
				});
			},
		);
	}

	protected async getIssueSession(
		options: IssueRelationshipConnection & { installationOrigin?: string },
		isHostSessionCurrent?: () => boolean,
	) {
		const credential = await this.getIssueCredential(options).catch((ex: unknown) =>
			isCancellationError(ex) ? undefined : issueWriteFailure(ex),
		);
		if (credential == null) return { ok: false, reason: 'no-connection' } as const;
		if ('reason' in credential) return credential;

		const isCurrent = () =>
			credential.guard.isCurrent() &&
			(isHostSessionCurrent == null || isHostSessionCurrent()) &&
			this.isIntegrationAccessEnabled() &&
			this.issueCredentials.get(options.connectionId) === credential;
		const isSessionCurrent = async () => isCurrent() && (await credential.guard.verify()) && isCurrent();
		return { ok: true, credential: credential, isCurrent: isCurrent, isSessionCurrent: isSessionCurrent } as const;
	}

	protected async withRelationshipSession<
		T extends
			| IssueRelationshipsResult
			| IssueRelationshipWriteResult
			| IssueLinksResult
			| IssueLinkWriteResult
			| ClosingReferencesResult
			| ClosingReferenceWriteResult
			| LinkedBranchesResult
			| LinkedBranchPrepareResult
			| LinkedBranchWriteResult
			| IssueParticipantsResult
			| IssueActivityResult
			| PullRequestCommentsResult
			| PullRequestCommentResult
			| PullRequestCommentPrepareResult
			| PullRequestCommentWriteResult
			| IssueCommentsResult
			| IssueCommentResult
			| IssueCommentPrepareResult
			| IssueCommentWriteResult
			| IssueArtifactsResult
			| IssueArtifactResult
			| IssueArtifactPrepareResult
			| IssueArtifactWriteResult
			| IssueReactionsResult
			| IssueReactionPrepareResult
			| IssueReactionWriteResult
			| IssueTransferResolveResult
			| ViewerIssueResult,
	>(
		options: IssueRelationshipConnection & { installationOrigin?: string },
		write: boolean,
		isHostSessionCurrent: (() => boolean) | undefined,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		run: (
			api: ProvidersApi['githubRelationships'],
			credentials: GitHubIssueRelationshipOptions,
			proof: string,
			accountId?: string,
		) => Promise<T>,
		session?: {
			captureConnectionProof?: (proof: string) => void;
			verifyAccount?: boolean;
			expectedAccountId?: string;
		},
	): Promise<T | IssueRelationshipFailure> {
		const notSent = write ? ({ mutationDispatched: false, outcome: 'not-sent' } as const) : {};
		const disconnected = { ok: false, reason: 'no-connection', ...notSent } as const;
		const { connectionId, expectedLogin } = options;
		const selected = await this.getIssueSession(options, isHostSessionCurrent);
		if (!selected.ok) return { ...selected, ...notSent };

		const { credential, isCurrent, isSessionCurrent } = selected;
		let unauthorized = false;
		const onUnauthorized = () => {
			unauthorized = true;
		};
		const token = credential.session.accessToken;
		const baseUrl = this.apiBaseUrlFor(credential.session);
		let sdkStarted = false;
		let result: T | IssueRelationshipFailure;
		try {
			const providers = await this.getProvidersApi();
			if (!(await isSessionCurrent()) || !isCurrent()) return disconnected;

			captureCurrency?.(isCurrent);
			let accountId: string | undefined;
			const viewerFailure =
				expectedLogin === undefined
					? undefined
					: await this.checkIssueLogin(
							credential.session,
							expectedLogin,
							isCurrent,
							onUnauthorized,
							session?.verifyAccount
								? id => {
										accountId = id;
									}
								: undefined,
						);

			if (viewerFailure != null) {
				result = { ok: false, reason: viewerFailure, ...notSent };
			} else if (
				session?.verifyAccount &&
				(accountId == null ||
					(session.expectedAccountId !== undefined && session.expectedAccountId !== accountId))
			) {
				result = disconnected;
			} else if ((expectedLogin === undefined || (await isSessionCurrent())) && isCurrent()) {
				sdkStarted = true;
				const requestMutation =
					this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
						? providers.githubEnterpriseRelationshipMutation
						: providers.githubRelationshipMutation;
				result = await run(
					providers.githubRelationships,
					{
						requestMutation: write ? requestMutation : undefined,
						token: token,
						baseUrl: baseUrl,
						isSessionCurrent: isSessionCurrent,
						isSessionCurrentNow: isCurrent,
						onUnauthorized: onUnauthorized,
					},
					credential.proof,
					accountId,
				);
			} else {
				result = disconnected;
			}
		} catch (ex) {
			result =
				sdkStarted && write
					? { ok: false, reason: 'unknown', outcome: 'unconfirmed' }
					: { ...issueWriteFailure(ex), ...notSent };
		}

		const verified = await isSessionCurrent().catch((ex: unknown) =>
			isCancellationError(ex) ? false : issueWriteFailure(ex),
		);
		const current = isCurrent();
		if (verified !== true || !current) {
			const lookupFailure = current && typeof verified === 'object' ? verified : undefined;
			if (lookupFailure != null && !result.ok) {
				return unauthorized && !write ? { ...result, reason: 'no-connection' } : result;
			}
			if (!write || !sdkStarted || (result.ok && 'unchanged' in result && result.unchanged)) {
				return lookupFailure != null ? { ...lookupFailure, ...notSent } : disconnected;
			}

			if (!result.ok) {
				return result.mutationDispatched === false ? { ...result, reason: 'no-connection' } : result;
			}

			return {
				ok: false,
				reason: lookupFailure?.reason ?? 'unknown',
				outcome: 'unconfirmed',
				...('previousParent' in result &&
					result.previousParent != null &&
					({ phase: 'attach', detached: true } as const)),
			};
		}

		if (unauthorized) {
			this.handleConnectionAuthenticationRejection(connectionId, true, token);
			if (!result.ok) return { ...result, reason: 'no-connection' };
		}

		if (result.ok) {
			session?.captureConnectionProof?.(credential.proof);
		}
		return result;
	}

	protected async checkIssueLogin(
		session: ProviderAuthenticationSession,
		expectedLogin: string,
		isCurrent: () => boolean,
		onUnauthorized: () => void,
		captureAccountId?: (id: string) => void,
	): Promise<'no-connection' | 'unknown' | 'unsupported' | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return 'unsupported';
		if (!isCurrent()) return 'no-connection';

		const login = await github.getWriteViewer(
			this,
			toTokenWithInfo(this.id, session),
			this.apiBaseUrlFor(session),
			onUnauthorized,
			captureAccountId,
		);
		if (!login) return 'unknown';
		return login.toLowerCase() === expectedLogin.toLowerCase() ? undefined : 'no-connection';
	}

	private async getIssueCredential({
		connectionId,
		expectedConnectionProof,
		installationOrigin,
	}: IssueRelationshipConnection & { installationOrigin?: string }) {
		const selectionCurrent = await this.authenticationService.captureConfiguredConnection(this.id, connectionId);
		if (!selectionCurrent?.()) return undefined;

		const cached = this.issueCredentials.get(connectionId);
		if (expectedConnectionProof != null && cached?.proof !== expectedConnectionProof) return undefined;

		const provider = await this.authenticationService.get(this.id);
		const descriptor = { ...this.authProviderDescriptor, connectionId: connectionId, cloud: true };
		const observe =
			this.id === GitCloudHostIntegrationId.GitHub && provider instanceof ObservedAuthenticationProvider
				? provider.captureRelationshipSession(descriptor)
				: undefined;
		let session = await this.resolveReadSessionOrThrow(connectionId, undefined);
		if (!this.isSelectedIssueSession(session, connectionId, installationOrigin)) return undefined;

		if (
			cached?.guard.isCurrent() &&
			isSameAuthenticationSession(cached.session, session) &&
			(await cached.guard.verify())
		) {
			return cached;
		}
		if (expectedConnectionProof != null) return undefined;

		let observed = observe?.(session);
		if (observed?.isRetired() && provider instanceof ObservedAuthenticationProvider) {
			const accountId = session.account.id;
			const capture = provider.captureRelationshipSession(descriptor);
			session = await this.resolveReadSessionOrThrow(connectionId, undefined);
			if (
				!this.isSelectedIssueSession(session, connectionId, installationOrigin) ||
				session.account.id !== accountId
			) {
				return undefined;
			}

			observed = capture(session);
		}
		const guard =
			observed == null
				? await this.authenticationService.trackStoredRelationshipSession(this.id, session)
				: { isCurrent: () => selectionCurrent() && observed.isCurrent(), verify: observed.verify };
		if (!selectionCurrent() || !guard?.isCurrent()) return undefined;

		const latest = this.issueCredentials.get(connectionId);
		if (latest !== cached) {
			return latest?.guard.isCurrent() && isSameAuthenticationSession(latest.session, session)
				? latest
				: undefined;
		}

		const credential = { proof: uuid(), session: session, guard: guard };
		this.issueCredentials.set(connectionId, credential);
		return credential;
	}

	private isSelectedIssueSession(
		session: ProviderAuthenticationSession | undefined,
		connectionId: string,
		installationOrigin?: string,
	): session is ProviderAuthenticationSession {
		if (session?.id !== connectionId || !session.accessToken) return false;

		if (this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise) {
			return (
				installationOrigin != null &&
				getGitHubEnterpriseWriteOrigin(session.baseUrl ?? (session.domain || this.domain), session.protocol) ===
					installationOrigin &&
				this.apiBaseUrlFor(session) === `${installationOrigin}/api/v3`
			);
		}

		return (
			matchesInstallationOrigin(session.domain, 'https://github.com') &&
			(session.baseUrl == null || matchesInstallationOrigin(session.baseUrl, 'https://github.com'))
		);
	}

	async mutateIssue(
		connectionId: string,
		input: GitHubIssueMutation,
		{
			expectedLogin,
			installationOrigin,
			isCurrent,
		}: { expectedLogin?: string; installationOrigin?: string; isCurrent?: () => boolean },
	): Promise<IssueWriteResult> {
		const cloning = input.action === 'create' && input.clone !== undefined;
		const notSent = cloning ? { mutationDispatched: false as const } : {};
		if (!isValidGitHubIssueMutation(input)) return { ok: false, reason: 'invalid-input', ...notSent };

		const prefilled = input.action === 'create' && (input.template !== undefined || input.clone !== undefined);
		if (prefilled && (this.id !== GitCloudHostIntegrationId.GitHub || !expectedLogin || !isCurrent?.())) {
			return { ok: false, reason: 'no-connection', mutationDispatched: false };
		}

		let beforeMutation = true;
		try {
			const api = await this.authenticationService.apis.github;

			const session = await this.resolveReadSessionOrThrow(connectionId, undefined);
			if (session?.id !== connectionId || !session.accessToken) {
				return { ok: false, reason: 'no-connection', ...notSent };
			}
			if (api == null) return { ok: false, reason: 'unsupported', ...notSent };

			const token = toTokenWithInfo(this.id, session);
			const baseUrl = this.apiBaseUrlFor(session);
			if (baseUrl != null && new URL(baseUrl).origin !== installationOrigin) {
				return { ok: false, reason: 'no-connection', ...notSent };
			}

			if (prefilled && !this.isSelectedIssueSession(session, connectionId)) {
				return { ok: false, reason: 'no-connection', mutationDispatched: false };
			}

			const isSessionCurrent = prefilled
				? async () => {
						const latest = await this.resolveReadSessionOrThrow(connectionId, undefined);
						return (
							this.isSelectedIssueSession(latest, connectionId) &&
							isSameAuthenticationSession(session, latest) &&
							this.isIntegrationAccessEnabled() &&
							isCurrent?.() === true
						);
					}
				: baseUrl == null
					? undefined
					: this.authenticationService.trackStoredSession(this.id, session);

			let unauthorized = false;
			const onUnauthorized = () => {
				unauthorized = true;
			};
			let result: IssueWriteResult;
			try {
				if (expectedLogin !== undefined) {
					const login = await api.getWriteViewer(this, token, baseUrl, onUnauthorized);
					if (login?.toLowerCase() !== expectedLogin.toLowerCase()) {
						return { ok: false, reason: 'no-connection', ...notSent };
					}
				}

				let readClone: ReadIssueClone | undefined;
				if (cloning && expectedLogin) {
					const providers = await this.getProvidersApi();
					readClone = async request => {
						const result = await providers.getIssueClonePrefill(request, expectedLogin, {
							token: token.accessToken,
							isSessionCurrent: isSessionCurrent,
							isSessionCurrentNow: isCurrent,
							onUnauthorized: onUnauthorized,
						});
						return unauthorized ? { ok: false, reason: 'no-connection' } : result;
					};
				}

				beforeMutation = false;
				result = await api.mutateIssue(this, token, input, {
					readClone: readClone,
					baseUrl: baseUrl,
					isSessionCurrent: isSessionCurrent,
					onUnauthorized: onUnauthorized,
				});
			} catch (ex) {
				const failure = issueWriteFailure(ex);
				result =
					beforeMutation && (prefilled || baseUrl != null) && (cloning || failure.reason === 'unknown')
						? { ...failure, mutationDispatched: false }
						: failure;
			}

			if (result.ok || unauthorized) {
				const current =
					isSessionCurrent == null ||
					(input.action === 'resolve'
						? await isSessionCurrent()
						: await isSessionCurrent().catch(() => false));
				if (current) {
					if (result.ok) {
						this.resetRequestExceptionCount('mutateIssue', connectionId);
					} else {
						this.handleConnectionAuthenticationRejection(
							connectionId,
							true,
							baseUrl != null || cloning ? session.accessToken : undefined,
						);
					}
				} else if (result.ok && input.action === 'resolve') {
					return { ok: false, reason: 'no-connection' };
				}
			}

			return result;
		} catch (ex) {
			const failure = issueWriteFailure(ex);
			return beforeMutation &&
				(prefilled || this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise) &&
				(cloning || failure.reason === 'unknown')
				? { ...failure, mutationDispatched: false }
				: failure;
		}
	}

	async resolvePullRequestWriteTarget(
		connectionId: string,
		input: GitHubPullRequestWriteTargetQuery,
		scope: { expectedLogin?: string; installationOrigin?: string },
	): Promise<PullRequestWriteTargetResult> {
		return this.withPullRequestWriteSession(connectionId, 'read', scope, (api, token, options) =>
			api.resolvePullRequestWriteTarget(this, token, input, options.onUnauthorized, options.baseUrl),
		);
	}

	async writePullRequest(
		connectionId: string,
		input: GitHubPullRequestWrite,
		scope: { expectedLogin?: string; installationOrigin?: string },
	): Promise<PullRequestWriteResult> {
		const result = await this.withPullRequestWriteSession(
			connectionId,
			'write',
			{ ...scope, flagCredentialChange: input.action === 'dequeue' },
			(api, token, options) =>
				api.writePullRequest(
					this,
					token,
					input,
					options.isSessionCurrent,
					options.onUnauthorized,
					options.baseUrl,
				),
		);
		if (
			result.ok ||
			result.reason === 'outcome-unknown' ||
			(scope.installationOrigin == null &&
				(input.action === 'merge' || input.action === 'enqueue' || input.action === 'dequeue'))
		) {
			const domain = scope.installationOrigin;
			this.ctx.cache.deletePullRequests(domain == null ? undefined : { id: this.id, domain: domain });
		}

		return result;
	}

	async getPullRequestCreateCapability(
		connectionId: string,
		input: GitHubPullRequestCreateTarget,
		scope: { expectedLogin?: string; installationOrigin?: string },
	): Promise<PullRequestCreateCapabilityResult> {
		return this.withPullRequestWriteSession(connectionId, 'read', scope, (api, token, options) =>
			api.getPullRequestCreateCapability(this, token, input, options.onUnauthorized, options.baseUrl),
		);
	}

	async getPullRequestDiff(
		connectionId: string,
		input: GitHubPullRequestDiff,
		scope: { expectedLogin: string },
	): Promise<PullRequestDiffResult> {
		if (this.id !== GitCloudHostIntegrationId.GitHub) return { ok: false, reason: 'unsupported' };

		return this.withReviewSession(connectionId, 'read', scope, (api, token, options) =>
			api.getPullRequestDiff(this, token, input, options.isSessionCurrent, options.onUnauthorized),
		);
	}

	async getPullRequestReviews(
		connectionId: string,
		input: GitHubPullRequestWriteTarget,
		scope: { expectedLogin: string; installationOrigin?: string },
	): Promise<PullRequestReviewsResult> {
		return this.withReviewSession(connectionId, 'read', scope, (api, token, options) =>
			api.getPullRequestReviews(this, token, input, options.onUnauthorized, options.baseUrl),
		);
	}

	async writePullRequestReview(
		connectionId: string,
		input: GitHubPullRequestReviewWrite,
		scope: { expectedLogin: string; installationOrigin?: string },
	): Promise<PullRequestReviewWriteResult> {
		const result = await this.withReviewSession(connectionId, 'write', scope, (api, token, options) =>
			api.writePullRequestReview(
				this,
				token,
				input,
				options.isSessionCurrent,
				options.onUnauthorized,
				options.baseUrl,
			),
		);
		if (result.ok || result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests(undefined);
		}

		if (result.ok && result.credentialChanged) {
			delete result.snapshot;
		}

		return result;
	}

	async getPullRequestReviewRequests(
		connectionId: string,
		input: GitHubPullRequestWriteTarget,
		scope: { expectedLogin: string; installationOrigin?: string },
	): Promise<PullRequestReviewRequestsResult> {
		return this.withReviewSession(connectionId, 'read', scope, (api, token, options) =>
			api.getPullRequestReviewRequests(this, token, input, options.onUnauthorized, options.baseUrl),
		);
	}

	async listPullRequestReviewRequestOptions(
		connectionId: string,
		input: GitHubPullRequestReviewRequestOptionsQuery,
		scope: { expectedLogin: string; installationOrigin?: string },
	): Promise<PullRequestReviewRequestOptionsResult> {
		return this.withReviewSession(connectionId, 'read', scope, (api, token, options) =>
			api.listPullRequestReviewRequestOptions(
				this,
				token,
				input,
				`${connectionId}:${scope.expectedLogin.toLowerCase()}`,
				options.onUnauthorized,
				options.baseUrl,
			),
		);
	}

	async writePullRequestReviewRequests(
		connectionId: string,
		input: GitHubPullRequestReviewRequestWrite,
		scope: { expectedLogin: string; installationOrigin?: string },
	): Promise<PullRequestReviewRequestWriteResult> {
		if (this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise || scope.installationOrigin != null) {
			return { ok: false, reason: 'unsupported' };
		}

		const result = await this.withReviewSession(connectionId, 'write', scope, (api, token, options) =>
			api.writePullRequestReviewRequests(this, token, input, options.isSessionCurrent, options.onUnauthorized),
		);
		if (result.ok || result.reason === 'outcome-unknown') {
			this.ctx.cache.deletePullRequests(undefined);
		}

		return result.ok && result.credentialChanged
			? { ok: true, status: result.status, credentialChanged: true }
			: result;
	}

	private async withReviewSession<T extends PullRequestSessionResult>(
		connectionId: string,
		operation: 'read' | 'write',
		{ expectedLogin, installationOrigin }: { expectedLogin: string; installationOrigin?: string },
		run: PullRequestWriteRun<T>,
	): Promise<T | PullRequestWriteFailure | { ok: false; reason: 'account-mismatch' }> {
		if (typeof expectedLogin !== 'string' || !expectedLogin) return { ok: false, reason: 'invalid-input' };
		if (this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise && installationOrigin == null) {
			return { ok: false, reason: 'no-connection' };
		}

		return this.withPullRequestWriteSession<T | { ok: false; reason: 'account-mismatch' }>(
			connectionId,
			operation,
			{
				expectedLogin: expectedLogin,
				installationOrigin: installationOrigin,
				flagCredentialChange: true,
				accountMismatch: { ok: false, reason: 'account-mismatch' },
			},
			run,
		);
	}

	private async withPullRequestWriteSession<T extends PullRequestSessionResult>(
		connectionId: string,
		operation: 'read' | 'write',
		{
			expectedLogin,
			installationOrigin,
			flagCredentialChange,
			accountMismatch,
		}: {
			expectedLogin?: string;
			installationOrigin?: string;
			flagCredentialChange?: boolean;
			accountMismatch?: NoInfer<T>;
		},
		run: PullRequestWriteRun<T>,
	): Promise<T | PullRequestWriteFailure> {
		try {
			const session = await this.resolveReadSessionOrThrow(connectionId, undefined);
			if (session?.id !== connectionId || !session.accessToken) return { ok: false, reason: 'no-connection' };

			if (
				installationOrigin != null &&
				getGitHubEnterpriseWriteOrigin(session.baseUrl ?? (session.domain || this.domain), session.protocol) !==
					installationOrigin
			) {
				return { ok: false, reason: 'no-connection' };
			}

			const api = await this.authenticationService.apis.github;
			if (api == null) return { ok: false, reason: 'unsupported' };

			const baseUrl = this.apiBaseUrlFor(session);
			if (baseUrl !== (installationOrigin == null ? undefined : `${installationOrigin}/api/v3`)) {
				return { ok: false, reason: 'no-connection' };
			}

			const isSessionCurrent =
				baseUrl != null
					? this.authenticationService.trackStoredSession(this.id, session)
					: async () => {
							const current = await this.resolveReadSessionOrThrow(connectionId, undefined);
							return (
								current != null &&
								getSessionIdentity(current) === getSessionIdentity(session) &&
								current.account?.id === session.account?.id
							);
						};
			const token = toTokenWithInfo(this.id, session);
			let unauthorized = false;
			const onUnauthorized = () => {
				unauthorized = true;
			};

			let result: T | PullRequestWriteFailure;
			try {
				if (expectedLogin !== undefined) {
					if (!(await isSessionCurrent())) return { ok: false, reason: 'no-connection' };

					const login = await api.getWriteViewer(this, token, baseUrl, onUnauthorized);
					const matches = login?.toLowerCase() === expectedLogin.toLowerCase();
					if ((!matches && (login == null || accountMismatch == null)) || !(await isSessionCurrent())) {
						return { ok: false, reason: 'no-connection' };
					}

					if (!matches && accountMismatch != null) return accountMismatch;
				}

				result = await run(api, token, {
					baseUrl: baseUrl,
					onUnauthorized: onUnauthorized,
					isSessionCurrent: isSessionCurrent,
				});
			} catch (ex) {
				result = pullRequestWriteFailure(ex);
			}

			if (unauthorized) {
				if (await isSessionCurrent().catch(() => false)) {
					this.handleConnectionAuthenticationRejection(connectionId, true, session.accessToken);
				}
				return { ok: false, reason: 'no-connection' };
			}

			if (result.ok) {
				const current =
					operation === 'read' ? await isSessionCurrent() : await isSessionCurrent().catch(() => false);
				if (current) {
					this.resetRequestExceptionCount('writePullRequest', connectionId);
				} else if (operation === 'read') {
					return { ok: false, reason: 'no-connection' };
				} else if (baseUrl != null || flagCredentialChange) {
					return { ...result, credentialChanged: true };
				}
			}

			return result;
		} catch (ex) {
			return pullRequestWriteFailure(ex);
		}
	}

	protected override async getProviderAccountForCommit(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		rev: string,
		options?: {
			avatarSize?: number;
		},
	): Promise<Account | UnidentifiedAuthor | undefined> {
		return (await this.authenticationService.apis.github)?.getAccountForCommit(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			rev,
			{
				...options,
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderAccountForEmail(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		email: string,
		options?: {
			avatarSize?: number;
		},
	): Promise<Account | undefined> {
		return (await this.authenticationService.apis.github)?.getAccountForEmail(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			email,
			{
				...options,
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderSshSigningKeysForEmails(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		emails: string[],
	): Promise<Map<string, string[]>> {
		const result = new Map<string, string[]>();

		const api = await this.authenticationService.apis.github;
		if (api == null) return result;

		const token = toTokenWithInfo(this.id, session);

		// Resolve each email to a login: GitHub noreply addresses encode it locally; the rest are resolved in a single
		// batched GraphQL request rather than one round-trip per email.
		const loginByEmail = new Map<string, string>();
		const toResolve: string[] = [];
		for (const email of emails) {
			const login = getGitHubNoReplyAddressParts(email)?.login;
			if (login != null) {
				loginByEmail.set(email.toLowerCase(), login);
			} else {
				toResolve.push(email);
			}
		}

		if (toResolve.length) {
			const resolved = await api.getAccountsForEmails(this, token, toResolve, {
				baseUrl: this.apiBaseUrlFor(session),
			});
			for (const [emailLower, login] of resolved) {
				loginByEmail.set(emailLower, login);
			}
		}

		// Fetch signing keys once per distinct login (REST has no batch endpoint), in bounded batches rather than firing
		// all lookups at once, to avoid a request burst that could trip secondary rate limiting. Then map keys to each email.
		const keysByLogin = new Map<string, string[]>();
		await batch([...new Set(loginByEmail.values())], sshSigningKeyResolveBatchSize, async login => {
			const keys = await api.getUserSshSigningKeys(this, token, login, { baseUrl: this.apiBaseUrlFor(session) });
			keysByLogin.set(
				login,
				keys.map(k => k.key),
			);
		});

		for (const [emailLower, login] of loginByEmail) {
			result.set(emailLower, keysByLogin.get(login) ?? []);
		}

		return result;
	}

	protected override async getProviderDefaultBranch(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
	): Promise<DefaultBranch | undefined> {
		return (await this.authenticationService.apis.github)?.getDefaultBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderLinkedIssueOrPullRequest(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		{ id }: { id: string; key: string },
	): Promise<IssueOrPullRequest | undefined> {
		return (await this.authenticationService.apis.github)?.getIssueOrPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			Number(id),
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderIssue(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		id: string,
	): Promise<Issue | undefined> {
		return (await this.authenticationService.apis.github)?.getIssue(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			Number(id),
			{
				baseUrl: this.apiBaseUrlFor(session),
				includeBody: true,
			},
		);
	}

	protected override async getProviderPullRequest(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		id: string,
	): Promise<PullRequest | undefined> {
		return (await this.authenticationService.apis.github)?.getPullRequest(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			parseInt(id, 10),
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderPullRequestForBranch(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		branch: string,
		options?: {
			avatarSize?: number;
			include?: PullRequestState[];
		},
	): Promise<PullRequest | undefined> {
		const { include, ...opts } = options ?? {};

		const toGitHubPullRequestState = (await import(/* webpackChunkName: "integrations" */ './github/models.js'))
			.toGitHubPullRequestState;
		return (await this.authenticationService.apis.github)?.getPullRequestForBranch(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			branch,
			{
				...opts,
				include: include?.map(s => toGitHubPullRequestState(s)),
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override async getProviderPullRequestForCommit(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		rev: string,
	): Promise<PullRequest | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the pull requests of a commit');
		}

		return github.getPullRequestForCommit(this, toTokenWithInfo(this.id, session), repo.owner, repo.name, rev, {
			baseUrl: this.apiBaseUrlFor(session),
		});
	}

	protected override async getProviderRepositoryMetadata(
		session: ProviderAuthenticationSession,
		repo: GitHubRepositoryDescriptor,
		cancellation?: AbortSignal,
	): Promise<RepositoryMetadata | undefined> {
		return (await this.authenticationService.apis.github)?.getRepositoryMetadata(
			this,
			toTokenWithInfo(this.id, session),
			repo.owner,
			repo.name,
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
			cancellation,
		);
	}

	protected override async getProviderOrganizationsForUser(
		session: ProviderAuthenticationSession,
	): Promise<ProviderHierarchyResult<ProviderOrganization> | undefined> {
		const api = await this.getProvidersApi();
		const result = await api.getGitHubOrgsForCurrentUser(toTokenWithInfo(this.id, session), {
			baseUrl: this.apiBaseUrlFor(session),
		});
		const webUrl =
			this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
				? this.getSelfManagedInstallationUrl(session)
				: `https://${this.domain}`;
		return {
			values: result.values.map(o => ({
				id: o.id,
				providerId: this.id,
				name: o.username,
				url: `${webUrl}/${o.username}`,
			})),
			...(result.truncated ? { truncated: true } : {}),
			...(result.metadata != null ? { metadata: result.metadata } : {}),
		};
	}

	protected override async getProviderRepositoriesForOrg(
		session: ProviderAuthenticationSession,
		org: string,
		options?: { cursor?: string },
	): Promise<ProviderHierarchyResult<ProviderRepository> | undefined> {
		const api = await this.getProvidersApi();
		return api.getReposForOrg(toTokenWithInfo(this.id, session), org, {
			baseUrl: this.apiBaseUrlFor(session),
			cursor: options?.cursor,
		});
	}

	protected override async getProviderRepositoriesForUser(
		session: ProviderAuthenticationSession,
		options?: { cursor?: string },
	): Promise<ProviderHierarchyResult<ProviderRepository> | undefined> {
		const api = await this.getProvidersApi();
		// `/user/repos` with the full affiliation set: the user's own repos, collaborations, and org-member
		// repos — matching gkcli's org-less `provider repos github` walk (not every repo of every org).
		return api.getReposForCurrentUser(toTokenWithInfo(this.id, session), {
			affiliations: ['owner', 'collaborator', 'organization_member'],
			baseUrl: this.apiBaseUrlFor(session),
			cursor: options?.cursor,
		});
	}

	public override async getRepoInfo(repo: {
		owner: string;
		name: string;
		project?: string;
		connectionId?: string;
	}): Promise<ProviderRepository | undefined> {
		const api = await this.getProvidersApi();
		// `connectionId` targets a specific account (multi-account); omitted reads the primary.
		const session = await this.resolveReadSessionOrThrow(repo.connectionId, undefined);
		if (session == null) return undefined;

		// `apiBaseUrlFor` is undefined for cloud (which is what selects the cloud endpoints) and the GHE instance base
		// for enterprise (inherited override).
		try {
			return await api.getRepo(toTokenWithInfo(this.id, session), repo.owner, repo.name, repo.project, {
				baseUrl: this.apiBaseUrlFor(session),
			});
		} catch (ex) {
			if (!(ex instanceof RequestNotFoundError)) throw ex;

			// GraphQL answers a repository its organization hides from this OAuth app (OAuth App access restrictions)
			// exactly as it answers a missing one, so a miss is confirmed over REST, which refuses such a repository
			// with a `403` saying why. Only that refusal replaces the miss: a REST read that cannot confirm either way
			// leaves the answer GraphQL gave.
			const github = await this.authenticationService.apis.github;
			try {
				await github?.getRepositoryAccess(this, toTokenWithInfo(this.id, session), repo.owner, repo.name, {
					baseUrl: this.apiBaseUrlFor(session),
				});
			} catch (refusal) {
				if (refusal instanceof AuthenticationError) throw refusal;
			}
			throw ex;
		}
	}

	/**
	 * The profile request that proves the credential; see `IntegrationBase.validateCredential`. Silent: a refusal
	 * here is rethrown to the read that asked, which reports it as it reports its own failure (or, for
	 * `resolveRepository`, as the resolution's warning), so the check must not raise a prompt of its own.
	 */
	protected override async validateCredential(session: ProviderAuthenticationSession): Promise<void> {
		const github = await this.authenticationService.apis.github;
		const account = await github?.getCurrentAccount(this, toTokenWithInfo(this.id, session), {
			baseUrl: this.apiBaseUrlFor(session),
			silent: true,
		});
		if (account == null) throw new Error('GitHub did not confirm the credential');
	}

	/**
	 * Names a confirmed credential's refusal from what GitHub said. A `403` whose explanation cites OAuth App access
	 * restrictions is an organization that has not approved the OAuth app this token belongs to; its remedy page is
	 * that app's page in the user's authorized apps, where they request an organization's approval, addressed by the
	 * client id GitHub reports on the refusal. Any other refusal is left unnamed, so the warning keeps GitHub's own
	 * words.
	 */
	protected override describeRefusal(
		session: ProviderAuthenticationSession,
		refusal: ProviderRefusal,
	): ProviderWarningCause | undefined {
		if (refusal.status !== 403 || !/\bOAuth App access restrictions\b/i.test(refusal.detail ?? '')) {
			return undefined;
		}

		const webUrl =
			this.id === GitSelfManagedHostIntegrationId.CloudGitHubEnterprise
				? this.getSelfManagedInstallationUrl(session)
				: `https://${this.domain}`;
		return {
			reason: 'oauth-app-not-allowed',
			...(refusal.oauthClientId != null
				? {
						remedyUrl: `${webUrl}/settings/connections/applications/${encodeURIComponent(refusal.oauthClientId)}`,
					}
				: {}),
		};
	}

	protected override async searchProviderMyPullRequests(
		session: ProviderAuthenticationSession,
		repos?: GitHubRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		return (await this.authenticationService.apis.github)?.searchMyPullRequests(
			this,
			toTokenWithInfo(this.id, session),
			{
				repos: repos?.map(r => `${r.owner}/${r.name}`),
				baseUrl: this.apiBaseUrlFor(session),
				silent: options?.silent,
				state: options?.state,
			},
			cancellation,
		);
	}

	protected override async getProviderMyPullRequestsForUser(
		session: ProviderAuthenticationSession,
		options?: {
			state?: PullRequestStateFilter[];
			cursor?: string;
			includeReviewRequested?: boolean;
			filters?: PullRequestFilter[];
			summary?: boolean;
			mergeQueue?: boolean;
		},
	): Promise<ProviderApiPagedResult<PullRequest> | undefined> {
		const explicitFilters = options?.filters?.length ? [...new Set(options.filters)] : undefined;
		// Every account-wide read goes through our own facet search — there is deliberately no SDK
		// `getPullRequestsForUser` fallback. It could express neither a state set, nor exact relationships (its
		// `involves:` is a different question), nor the full projection, so which reads it could serve depended on
		// the options, and the two routes disagreed on more than they had to: only this one applies the Launchpad
		// ignored/included repository and organization qualifiers, so the same read returned different pull
		// requests depending on options that were supposed to affect only projection or relationship. With no
		// state and no filters this emits a single facet with no relationship qualifier, which is GitHub's own
		// `involves:@me` and `is:open` default — the same question the fallback asked, now on one route.
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const requestedStates: PullRequestStateFilter[] =
			options?.state != null && options.state.length > 0 ? [...new Set(options.state)] : ['open'];
		const facets =
			explicitFilters?.length != null
				? requestedStates.flatMap(state =>
						explicitFilters.map(filter => ({
							key: `${state}:${filter}`,
							state: state,
							search: gitHubPullRequestRelationshipQualifiers[filter],
						})),
					)
				: requestedStates.flatMap(state => [
						{ key: state, state: state, search: undefined },
						...(options?.includeReviewRequested === true
							? [
									{
										key: `${state}:${PullRequestFilter.ReviewRequested}`,
										state: state,
										search: gitHubPullRequestRelationshipQualifiers[
											PullRequestFilter.ReviewRequested
										],
									},
								]
							: []),
					]);
		const cursors = parsePullRequestFacetCursor(options?.cursor);
		const hasResumableFacetCursor = Object.keys(cursors).length !== 0;
		const facetsWithCursor = facets.filter(facet => cursors[facet.key] != null);
		// The first call has no cursor, so query every requested state. A continuation only happens after a
		// prior page reported `more:true`, whose bundle carries a cursor for each facet still in flight;
		// facets absent from the bundle are exhausted, so re-querying them from scratch would refetch the
		// same PRs (duplicated by the dedup-free sweep) and waste an API call per page. Query only the
		// states that still have a cursor, but degrade a malformed/empty cursor bundle, or one that doesn't
		// apply to the current requested states, to the first page rather than returning an empty page.
		const facetsToQuery =
			options?.cursor != null && hasResumableFacetCursor && facetsWithCursor.length !== 0
				? facetsWithCursor
				: facets;
		const results = await Promise.allSettled(
			facetsToQuery.map(async facet => ({
				key: facet.key,
				result: await github.searchMyPullRequestsPage(this, toTokenWithInfo(this.id, session), {
					baseUrl: this.apiBaseUrlFor(session),
					state: facet.state,
					cursor: cursors[facet.key],
					summary: options?.summary,
					mergeQueue: options?.mergeQueue,
					...(facet.search != null ? { search: facet.search, includeDefaultInvolvement: false } : undefined),
				}),
			})),
		);
		if (results.every(result => result.status === 'rejected')) {
			const first = results[0];
			if (first?.status === 'rejected') throw first.reason;
		}

		const values = new Map<string, PullRequest>();
		const nextCursors: GitHubPullRequestFacetCursor = {};
		const failures = [];
		let hasMore = false;
		let truncated = false;
		let totalCount: number | undefined;
		let structuralIncompleteness = false;
		let unkeyedPullRequest = 0;
		for (const outcome of results) {
			if (outcome.status === 'rejected') {
				failures.push(toCollectionScopeFailure({ providerId: this.id }, outcome.reason));
				truncated = true;
				continue;
			}

			const { key, result } = outcome.value;
			for (const pr of result.values) {
				const identity = getProviderPullRequestIdentity(pr) ?? `unkeyed:${unkeyedPullRequest++}`;
				if (!values.has(identity)) {
					values.set(identity, pr);
				}
			}
			if (result.hasMore) {
				if (result.cursor == null || result.cursor === '{}' || result.cursor === cursors[key]) {
					truncated = true;
					structuralIncompleteness = true;
				} else {
					hasMore = true;
					nextCursors[key] = result.cursor;
				}
			}
			if (result.truncated) {
				truncated = true;
				if (result.totalCount != null) {
					totalCount = Math.max(totalCount ?? 0, result.totalCount);
				}
			}
		}

		return {
			values: [...values.values()],
			paging: {
				more: hasMore,
				cursor: hasMore ? JSON.stringify({ type: 'cursor', cursors: nextCursors }) : '{}',
				truncated: truncated || undefined,
				...(totalCount != null ? { totalCount: totalCount } : undefined),
			},
			...(failures.length || structuralIncompleteness
				? {
						metadata: {
							completeness: 'partial' as const,
							...(failures.length ? { failures: failures } : {}),
						},
					}
				: undefined),
		};
	}

	protected override async searchProviderMyIssues(
		session: ProviderAuthenticationSession,
		repos?: GitHubRepositoryDescriptor[],
		cancellation?: AbortSignal,
	): Promise<IssueShape[] | undefined> {
		return (await this.searchProviderMyIssuesWithTruncation(session, repos, cancellation))?.values;
	}

	/**
	 * GitHub's account-wide issue search pages authored/assigned/mentioned independently behind one composite
	 * cursor. This variant preserves that cursor and the provider's 1,000-result search ceiling signal.
	 *
	 * `options.filters` selects which of those three searches run, so a caller can narrow the union to just its
	 * own slice (e.g. `[Assignee]` ⇒ `assignee:@me`). Omitted keeps GitHub's own definition of "mine" (all three).
	 */
	protected override async searchProviderMyIssuesWithTruncation(
		session: ProviderAuthenticationSession,
		repos?: GitHubRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchMyIssuesOptions,
	): Promise<{ values: IssueShape[]; truncated: boolean } | undefined> {
		// `includeAllAssignees` becomes `assignee:*`, which needs a scope to mean anything — with none it matches
		// millions of issues across all of GitHub rather than "assigned to anyone in the user's world". ANY scope
		// works (one repo, several, or an org), so this refuses only the genuinely unscoped read; the scoped
		// "assigned to anyone over these repos" request is served by `searchIssuesPage`.
		if ((repos == null || repos.length === 0) && options?.includeAllAssignees) {
			throw new IntegrationReadUnavailableError(
				this.name,
				'`includeAllAssignees` is not supported for account-wide issue reads; scope the read to repositories instead.',
			);
		}

		return (await this.authenticationService.apis.github)?.searchMyIssues(
			this,
			toTokenWithInfo(this.id, session),
			{
				repos: repos?.map(r => `${r.owner}/${r.name}`),
				baseUrl: this.apiBaseUrlFor(session),
				includeBody: true,
				includeAllAssignees: options?.includeAllAssignees,
				cursor: options?.cursor,
				pageSize: options?.pageSize,
				sort: options?.sort,
				categories: options?.filters?.length
					? {
							authored: options.filters.includes(IssueFilter.Author),
							assigned: options.filters.includes(IssueFilter.Assignee),
							mentioned: options.filters.includes(IssueFilter.Mention),
						}
					: undefined,
			},
			cancellation,
		);
	}

	/**
	 * Filtered pull-request search over a repository/organization or explicit current-user relationship scope. The
	 * API client owns criteria sanitizing, facet unioning, ordering, and the composite cursor that carries GitHub's
	 * result-ceiling signal across pages.
	 */
	protected override async searchProviderPullRequestsPage(
		session: ProviderAuthenticationSession,
		options: {
			repos?: ProviderRepoInput[];
			org?: string;
			criteria?: PullRequestSearchCriteria;
			cursor?: string;
			pageSize?: number;
			summary?: boolean;
			mergeQueue?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<ProviderPullRequestSearchPage | undefined> {
		return (await this.authenticationService.apis.github)?.searchPullRequestsPage(
			this,
			toTokenWithInfo(this.id, session),
			{
				repos: options.repos?.map(r => `${r.namespace}/${r.name}`),
				org: options.org,
				criteria: options.criteria,
				baseUrl: this.apiBaseUrlFor(session),
				cursor: options.cursor,
				pageSize: options.pageSize,
				summary: options.summary,
				mergeQueue: options.mergeQueue,
			},
			cancellation,
		);
	}

	/**
	 * The filtered issue search: one GraphQL request per page, no forced relationship to the current user, and no
	 * route through the SDK's repo-scoped read (whose over-limit recovery walk can spend up to 128 requests).
	 *
	 * The criteria → qualifier translation and the ordering guarantee live in the API client
	 * (`GitHubApi.searchIssuesPage`), which is also where user input is sanitized so it can't inject a qualifier.
	 */
	protected override async searchProviderIssuesPage(
		session: ProviderAuthenticationSession,
		options: {
			repos?: ProviderRepoInput[];
			org?: string;
			criteria?: IssueSearchCriteria;
			cursor?: string;
			pageSize?: number;
		},
		cancellation?: AbortSignal,
	): Promise<ProviderIssueSearchPage | undefined> {
		return (await this.authenticationService.apis.github)?.searchIssuesPage(
			this,
			toTokenWithInfo(this.id, session),
			{
				// `namespace` is the owner for GitHub, which is how a `repo:` qualifier names a repository.
				repos: options.repos?.map(r => `${r.namespace}/${r.name}`),
				org: options.org,
				criteria: options.criteria,
				baseUrl: this.apiBaseUrlFor(session),
				includeBody: true,
				cursor: options.cursor,
				pageSize: options.pageSize,
			},
			cancellation,
		);
	}

	/**
	 * Counts several scopes in ONE request. GitHub's `search` reports `issueCount` on a zero-node selection, so a
	 * count preview costs no issue transfer — measured, 30 aliased counts are a single rate-limit point.
	 */
	protected override async countProviderIssues(
		session: ProviderAuthenticationSession,
		scopes: readonly { repos?: ProviderRepoInput[]; org?: string; criteria?: IssueSearchCriteria }[],
		cancellation?: AbortSignal,
	): Promise<(number | undefined)[] | undefined> {
		return (await this.authenticationService.apis.github)?.countIssues(
			this,
			toTokenWithInfo(this.id, session),
			scopes.map(s => ({
				repos: s.repos?.map(r => `${r.namespace}/${r.name}`),
				org: s.org,
				criteria: s.criteria,
			})),
			{ baseUrl: this.apiBaseUrlFor(session) },
			cancellation,
		);
	}

	/**
	 * Resolves several issues by `(owner, repo, number)` by aliasing the point read rather than a search — see
	 * {@link GitHubApi.getIssuesBatch} for why that distinction is the whole design — chunked into requests of up
	 * to {@link issuesBatchChunkSize} coordinates, run with bounded concurrency. Settled per target already: a
	 * coordinate whose alias fails on its own (e.g. an org enforcing SAML SSO the token isn't authorized for)
	 * rejects only that slot, and a chunk that throws rejects only its own slots.
	 */
	protected override async getProviderIssuesBatch(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<IssueShape | undefined>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		return readChunked(
			coordinates,
			issuesBatchChunkSize,
			chunkCoordinates =>
				github.getIssuesBatch(
					this,
					toTokenWithInfo(this.id, session),
					chunkCoordinates.map(c => ({ owner: c.owner, repo: c.repo, number: c.number })),
					{ baseUrl: this.apiBaseUrlFor(session), includeBody: true },
					cancellation,
				),
			issue => issue,
		);
	}

	/**
	 * Resolves several pull requests by `(owner, repo, number)` by aliasing the point read — see
	 * {@link GitHubApi.getPullRequestsBatch} — chunked into requests of up to {@link pullRequestsBatchChunkSize}
	 * coordinates, run with bounded concurrency. Rows take the same conversion as the account-wide list rows, so a
	 * pull request reads the same whichever of the two returned it.
	 *
	 * A chunk that throws rejects only its own slots, so its sibling chunks still answer.
	 */
	protected override async getProviderPullRequestsBatch(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options:
			| {
					currentAccount?: { id: string; username?: string };
					mergeQueue?: boolean;
					checkRuns?: boolean;
					checkRunsRequired?: boolean;
			  }
			| undefined,
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const currentAccount = options?.currentAccount;
		const mergeQueue = options?.mergeQueue;
		const checkRuns = options?.checkRuns;
		const checkRunsRequired = options?.checkRunsRequired;
		return readChunked(
			coordinates,
			pullRequestsBatchChunkSize,
			chunkCoordinates =>
				github.getPullRequestsBatch(
					this,
					toTokenWithInfo(this.id, session),
					chunkCoordinates.map(c => ({ owner: c.owner, repo: c.repo, number: c.number })),
					{
						baseUrl: this.apiBaseUrlFor(session),
						mergeQueue: mergeQueue,
						checkRuns: checkRuns,
						checkRunsRequired: checkRunsRequired,
					},
					cancellation,
				),
			(pr): PullRequestShape | undefined =>
				pr != null
					? stampNativePullRequest(pr, { currentAccount: currentAccount, projection: 'batch' })
					: undefined,
		);
	}

	protected override async getProviderPullRequestsForCommits(
		session: ProviderAuthenticationSession,
		repo: { owner: string; repo: string; project?: string },
		shas: readonly string[],
		options: { mergeQueue?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestShape | undefined>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) {
			throw new IntegrationReadUnavailableError(this.name, 'no client to read the pull requests of commits');
		}

		const send = this.commitFanOutGate(cancellation);
		return readChunked(
			shas,
			pullRequestsBatchChunkSize,
			chunkShas =>
				send(() =>
					github.getPullRequestsForCommits(
						this,
						toTokenWithInfo(this.id, session),
						repo.owner,
						repo.repo,
						chunkShas,
						{ baseUrl: this.apiBaseUrlFor(session), mergeQueue: options.mergeQueue },
						cancellation,
					),
				),
			(pr): PullRequestShape | undefined => pr,
		);
	}

	/**
	 * The cheap check behind the batch issue read's etags: {@link getProviderIssuesBatch}'s chunks and failure
	 * isolation over {@link GitHubApi.getIssuesEtagFieldsBatch}, which selects only an issue's change state plus the
	 * selection of each of `options.etagIncludes`.
	 */
	protected override async getProviderIssuesEtagFields(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { etagIncludes?: readonly IssueEtagInclude[] },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<IssueEtagFields | undefined>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const etagIncludes = options.etagIncludes ?? [];
		return readChunked(
			coordinates,
			issuesBatchChunkSize,
			chunkCoordinates =>
				github.getIssuesEtagFieldsBatch(
					this,
					toTokenWithInfo(this.id, session),
					chunkCoordinates.map(c => ({ owner: c.owner, repo: c.repo, number: c.number })),
					{ baseUrl: this.apiBaseUrlFor(session), etagIncludes: etagIncludes },
					cancellation,
				),
			(node): IssueEtagFields | undefined => (node != null ? toIssueEtagFields(node, etagIncludes) : undefined),
		);
	}

	protected override async getProviderPullRequestCheckLogs(
		session: ProviderAuthenticationSession,
		targets: readonly PullRequestCheckLogCoordinate[],
		options: { tailLines: number },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestCheckLog>[] | undefined> {
		const decoded: { owner: string; repo: string; ref: GitHubCheckRunRef }[] = [];
		for (const target of targets) {
			const ref = decodeGitHubCheckRunId(target.checkRunId);
			if (ref == null) {
				throw new IntegrationReadUnavailableError(
					this.name,
					`check run id '${target.checkRunId}' is not one a pull request read returned.`,
				);
			}

			decoded.push({ owner: target.owner, repo: target.repo, ref: ref });
		}

		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const token = toTokenWithInfo(this.id, session);
		const read = { baseUrl: this.apiBaseUrlFor(session), tailLines: options.tailLines };
		return readChunked(
			decoded,
			aliasedQueryChunkSize,
			chunkTargets => github.getCheckRunLogs(this, token, chunkTargets, read, cancellation),
			log => log,
		);
	}

	protected override async getProviderPullRequestActivity(
		session: ProviderAuthenticationSession,
		targets: readonly PullRequestActivityCoordinate[],
		options: { limit: number },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestActivityPage | undefined>[] | undefined> {
		const decoded: GitHubPullRequestActivityTarget[] = [];
		for (const target of targets) {
			const cursor = target.cursor != null ? decodePullRequestActivityCursor(target.cursor) : undefined;
			if (target.cursor != null && cursor == null) {
				throw new IntegrationReadUnavailableError(
					this.name,
					`cursor '${target.cursor}' is not one a pull request activity read returned.`,
				);
			}

			decoded.push({ owner: target.owner, repo: target.repo, number: target.number, cursor: cursor });
		}

		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const token = toTokenWithInfo(this.id, session);
		const read = { baseUrl: this.apiBaseUrlFor(session), limit: options.limit };
		return readChunked(
			decoded,
			aliasedQueryChunkSize,
			chunkTargets => github.getPullRequestActivity(this, token, chunkTargets, read, cancellation),
			page => page,
		);
	}

	/**
	 * The cheap check behind the batch pull request read's etags: {@link getProviderPullRequestsBatch}'s chunks and
	 * failure isolation over {@link GitHubApi.getPullRequestsEtagFieldsBatch}, which selects only a pull request's
	 * change state plus the selection of each of `options.etagIncludes`.
	 */
	protected override async getProviderPullRequestsEtagFields(
		session: ProviderAuthenticationSession,
		coordinates: readonly { owner: string; repo: string; number: number; project?: string }[],
		options: { etagIncludes?: readonly PullRequestEtagInclude[]; mergeQueue?: boolean; checkRuns?: boolean },
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<PullRequestEtagFields | undefined>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const etagIncludes = options.etagIncludes ?? [];
		const mergeQueue = options.mergeQueue;
		const checkRuns = options.checkRuns === true;
		return readChunked(
			coordinates,
			pullRequestsBatchChunkSize,
			chunkCoordinates =>
				github.getPullRequestsEtagFieldsBatch(
					this,
					toTokenWithInfo(this.id, session),
					chunkCoordinates.map(c => ({ owner: c.owner, repo: c.repo, number: c.number })),
					{
						baseUrl: this.apiBaseUrlFor(session),
						etagIncludes: etagIncludes,
						mergeQueue: mergeQueue,
						checkRuns: checkRuns,
					},
					cancellation,
				),
			(node): PullRequestEtagFields | undefined =>
				node != null ? toPullRequestEtagFields(node, etagIncludes) : undefined,
		);
	}

	/**
	 * Finds each branch's pull requests by aliasing a head-ref-name query per distinct repository and branch — see
	 * {@link GitHubApi.getPullRequestsForBranches} — chunked and converted as {@link getProviderPullRequestsBatch} is.
	 * Failures are isolated per query rather than per target: a chunk that throws rejects only its own targets, and a
	 * query that fails, or whose rows can't be converted, rejects every target that shares it, and only those.
	 *
	 * That query matches the branch NAME across every fork and filters by head repository afterwards, so a name
	 * many forks share (`main`, `patch-1`) comes back `truncated` whether or not anything it left out could match.
	 * Only those targets take a second step: {@link GitHubApi.getPullRequestNumbersForBranch} asks REST, which
	 * filters by head owner on the server, for the numbers that match, and any number the first step didn't return
	 * is resolved through {@link getProviderPullRequestsBatch}, so its row is identical to the others. The answer
	 * is the UNION of both steps: REST can't see a pull request from a since-deleted fork, which the first step still
	 * matches by its owner, so a deleted fork's pull request on the first step's page is kept. One past that page
	 * can't be found by either step, so on such a target a deleted fork's pull request may be missing from an
	 * answer that isn't `truncated`. A target whose second step fails is rejected, never answered from the first
	 * step alone.
	 */
	protected override async getProviderPullRequestsForBranches(
		session: ProviderAuthenticationSession,
		targets: readonly { owner: string; repo: string; project?: string; branch: string; headOwner?: string }[],
		options: {
			currentAccount?: { id: string; username?: string };
			limit: number;
			mergeQueue?: boolean;
			checkRuns?: boolean;
		},
		cancellation?: AbortSignal,
	): Promise<PromiseSettledResult<{ pullRequests: PullRequestShape[]; truncated: boolean }>[] | undefined> {
		const github = await this.authenticationService.apis.github;
		if (github == null) return undefined;

		const tokenWithInfo = toTokenWithInfo(this.id, session);
		const baseUrl = this.apiBaseUrlFor(session);
		const currentAccount = options.currentAccount;
		// Targets that differ only by `headOwner` send the same query, since the owner filter runs on the
		// returned rows, so each distinct query is chunked and sent once and answers every target in its group.
		const groups = new Map<string, { owner: string; repo: string; branch: string; indices: number[] }>();
		targets.forEach((t, i) => {
			// GitHub resolves an owner and repository case-insensitively, but matches the head ref name exactly.
			const key = `${t.owner.toLowerCase()}/${t.repo.toLowerCase()}\0${t.branch}`;
			const group = groups.get(key);
			if (group != null) {
				group.indices.push(i);
			} else {
				groups.set(key, { owner: t.owner, repo: t.repo, branch: t.branch, indices: [i] });
			}
		});

		const queries = [...groups.values()];
		const groupSlots = await readChunked(
			queries,
			pullRequestsBatchChunkSize,
			chunkGroups =>
				github.getPullRequestsForBranches(
					this,
					tokenWithInfo,
					chunkGroups.map(g => ({
						owner: g.owner,
						repo: g.repo,
						branch: g.branch,
						headOwners: g.indices.map(i => targets[i].headOwner),
					})),
					{
						baseUrl: baseUrl,
						limit: options.limit,
						mergeQueue: options.mergeQueue,
						checkRuns: options.checkRuns,
					},
					cancellation,
				),
			(found): { pullRequests: PullRequestShape[][]; truncated: boolean } => ({
				pullRequests: found.pullRequests.map(prs =>
					prs.map(pr => stampNativePullRequest(pr, { currentAccount: currentAccount, projection: 'batch' })),
				),
				truncated: found.truncated,
			}),
		);

		// Back to one slot per target. A rejected group rejects each of its targets, and only those.
		const slots: PromiseSettledResult<{ pullRequests: PullRequestShape[]; truncated: boolean }>[] = [];
		queries.forEach((g, gi) => {
			const slot = groupSlots[gi];
			g.indices.forEach((targetIndex, j) => {
				slots[targetIndex] =
					slot.status === 'rejected'
						? slot
						: {
								status: 'fulfilled',
								value: { pullRequests: slot.value.pullRequests[j], truncated: slot.value.truncated },
							};
			});
		});

		const ambiguous = slots.flatMap((slot, i) =>
			slot.status === 'fulfilled' && slot.value.truncated ? [{ index: i, found: slot.value.pullRequests }] : [],
		);
		if (!ambiguous.length) return slots;

		const heads = await mapSettledBounded(ambiguous, providerFanOutConcurrency, async a => {
			const t = targets[a.index];
			const head = await github.getPullRequestNumbersForBranch(
				this,
				tokenWithInfo,
				t.owner,
				t.repo,
				t.branch,
				{ baseUrl: baseUrl, headOwner: t.headOwner, limit: options.limit },
				cancellation,
			);
			const found = new Set(a.found.map(pr => pr.number));
			return { numbers: head.numbers.filter(n => !found.has(n)), truncated: head.truncated };
		});
		const extras = await resolveBranchPullRequests(
			ambiguous.map(a => targets[a.index]),
			heads,
			coordinates =>
				this.getProviderPullRequestsBatch(
					session,
					coordinates,
					{
						currentAccount: currentAccount,
						mergeQueue: options.mergeQueue,
						checkRuns: options.checkRuns,
						// KEEP: the by-name query can't read `isRequired`; reading it here would split one target's rows.
						checkRunsRequired: false,
					},
					cancellation,
				),
		);

		const settled = [...slots];
		ambiguous.forEach((a, i) => {
			const extra = extras[i];
			if (extra.status === 'rejected') {
				settled[a.index] = extra;
				return;
			}

			const pullRequests = [...a.found, ...extra.value.pullRequests].sort(
				(x, y) => y.updatedDate.getTime() - x.updatedDate.getTime(),
			);
			settled[a.index] = {
				status: 'fulfilled',
				value: {
					pullRequests: pullRequests.slice(0, options.limit),
					truncated: extra.value.truncated || pullRequests.length > options.limit,
				},
			};
		});
		return settled;
	}

	/**
	 * Counts several pull-request scopes in ONE request. Like {@link countProviderIssues}, GitHub's `search`
	 * reports `issueCount` on a zero-node selection, so a count preview costs no pull-request transfer.
	 */
	protected override async countProviderPullRequests(
		session: ProviderAuthenticationSession,
		scopes: readonly { repos?: ProviderRepoInput[]; org?: string; criteria?: PullRequestSearchCriteria }[],
		cancellation?: AbortSignal,
	): Promise<ProviderPullRequestCount[] | undefined> {
		const counts = await (
			await this.authenticationService.apis.github
		)?.countPullRequests(
			this,
			toTokenWithInfo(this.id, session),
			scopes.map(s => ({
				repos: s.repos?.map(r => `${r.namespace}/${r.name}`),
				org: s.org,
				criteria: s.criteria,
			})),
			{ baseUrl: this.apiBaseUrlFor(session) },
			cancellation,
		);
		// `issueCount` is the search's own total, never a floor, so no slot is a lower bound.
		return counts?.map(count => ({ count: count }));
	}

	protected override async searchProviderPullRequests(
		session: ProviderAuthenticationSession,
		searchQuery: string,
		repos?: GitHubRepositoryDescriptor[],
		cancellation?: AbortSignal,
		options?: SearchPullRequestsOptions,
	): Promise<PullRequest[] | undefined> {
		return (await this.authenticationService.apis.github)?.searchPullRequests(
			this,
			toTokenWithInfo(this.id, session),
			{
				search: searchQuery,
				repos: repos?.map(r => `${r.owner}/${r.name}`),
				baseUrl: this.apiBaseUrlFor(session),
				...options,
			},
			cancellation,
		);
	}

	/**
	 * Stack membership for every stacked pull request in the repository, keyed by pull request number.
	 *
	 * List surfaces get their pull requests from the shared providers API, and our mapping of those drops the
	 * `stack` it reports, so the `stack`/`stackEntry` fields selected on the native per-pull-request reads never
	 * reach them. This fills that gap in a single request for the whole repository, rather than a
	 * per-pull-request enrichment that would scale with the list.
	 *
	 * `undefined` means unavailable (not enrolled in the preview, or not connected) as distinct from an
	 * empty map, which means the repository genuinely has no stacks.
	 */
	override async getStacksByPullRequestNumber(
		owner: string,
		repo: string,
		cancellation?: AbortSignal,
	): Promise<Map<number, PullRequestStackInfo> | undefined> {
		// The shared read path: like `getSession()` it refreshes an expired session before use, but it throws a
		// failed refresh as the failure rather than answering as if not connected.
		const session = await this.resolveReadSessionOrThrow(undefined, undefined);
		if (session == null) return undefined;

		const stacks = await (
			await this.authenticationService.apis.github
		)?.getRepositoryStacks(
			this,
			toTokenWithInfo(this.id, session),
			owner,
			repo,
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
			cancellation,
		);
		if (stacks == null) return undefined;

		const byNumber = new Map<number, PullRequestStackInfo>();
		for (const stack of stacks) {
			// KEEP: skip a malformed entry — the public-preview payload arrives through an unvalidated cast.
			const members = stack?.pull_requests;
			const baseRef = stack?.base?.ref;
			if (members == null || baseRef == null) continue;

			const mergedLayers = members.filter(pr => pr.merged_at != null).length;
			members.forEach((pr, i) => {
				byNumber.set(pr.number, {
					id: String(stack.id),
					number: stack.number,
					size: members.length,
					position: i + 1,
					baseRef: baseRef,
					mergedLayers: mergedLayers,
				});
			});
		}

		return byNumber;
	}

	/**
	 * Merge-queue entries for the given base branches, keyed by pull request number — the same gap as
	 * {@link getStacksByPullRequestNumber}: the repository-scoped list read comes from provider-apis, which selects no
	 * merge queue. One request for every branch. `undefined` means unavailable (GitHub Enterprise Server, a repository
	 * not found, or not connected); an empty map means nothing is queued.
	 *
	 * INTERIM: remove once provider-apis carries the merge-queue entry on its pull requests (goals S6).
	 */
	override async getMergeQueueEntriesByPullRequestNumber(
		owner: string,
		repo: string,
		branches: readonly string[],
		cancellation?: AbortSignal,
	): Promise<Map<number, PullRequestMergeQueueEntry> | undefined> {
		const session = await this.resolveReadSessionOrThrow(undefined, undefined);
		if (session == null) return undefined;

		return (await this.authenticationService.apis.github)?.getMergeQueueEntriesForBranches(
			this,
			toTokenWithInfo(this.id, session),
			owner,
			repo,
			branches,
			{ baseUrl: this.apiBaseUrlFor(session) },
			cancellation,
		);
	}

	/**
	 * The ordered layers of the stack the given pull request belongs to, bottom to top.
	 *
	 * There is no per-pull-request stacks endpoint, so this reuses the same repository-wide stacks read
	 * as {@link getStacksByPullRequestNumber} and picks out the one stack containing the given pull
	 * request.
	 *
	 * `undefined` when the host has no stacks concept, the repository isn't enrolled in the preview, or
	 * the pull request isn't stacked.
	 */
	override async getStackLayersForPullRequest(
		owner: string,
		repo: string,
		pullRequestNumber: number,
		cancellation?: AbortSignal,
	): Promise<PullRequestStackLayers | undefined> {
		// The shared read path: like `getSession()` it refreshes an expired session before use, but it throws a
		// failed refresh as the failure rather than answering as if not connected.
		const session = await this.resolveReadSessionOrThrow(undefined, undefined);
		if (session == null) return undefined;

		const stacks = await (
			await this.authenticationService.apis.github
		)?.getRepositoryStacks(
			this,
			toTokenWithInfo(this.id, session),
			owner,
			repo,
			{
				baseUrl: this.apiBaseUrlFor(session),
			},
			cancellation,
		);
		if (stacks == null) return undefined;

		for (const stack of stacks) {
			// Defensive: this is a public-preview payload reaching us through an unvalidated cast, and a
			// malformed stack must be skipped, not thrown on.
			const members = stack?.pull_requests;
			const baseRef = stack?.base?.ref;
			if (members == null || baseRef == null) continue;

			if (!members.some(pr => pr.number === pullRequestNumber)) continue;

			// `pull_requests` is already ordered bottom to top.
			const layers: PullRequestStackLayer[] = [];
			for (const layer of members) {
				const headRef = layer.head?.ref;
				if (headRef == null) continue;

				layers.push({
					number: layer.number,
					headRef: headRef,
					headSha: layer.head.sha,
					merged: layer.merged_at != null,
					draft: layer.draft === true,
				});
			}

			return {
				id: String(stack.id),
				number: stack.number,
				baseRef: baseRef,
				layers: layers,
			};
		}

		return undefined;
	}

	protected override async mergeProviderPullRequest(
		session: ProviderAuthenticationSession,
		pr: PullRequest,
		options?: {
			mergeMethod?: PullRequestMergeMethod;
		},
		cancellation?: AbortSignal,
	): Promise<boolean> {
		const id = pr.nodeId;
		const headRefSha = pr.refs?.head?.sha;
		if (id == null || headRefSha == null) return false;

		const api = await this.authenticationService.apis.github;

		// GitHub rejects stacked pull requests on the legacy merge mutation, so they take the
		// asynchronous merge instead — which also lands every layer below this one.
		if (pr.stack != null) {
			return (
				(await api?.mergeStackedPullRequest(
					this,
					toTokenWithInfo(this.id, session),
					pr.repository.owner,
					pr.repository.repo,
					Number(pr.id),
					headRefSha,
					{
						mergeMethod: options?.mergeMethod,
						baseUrl: this.apiBaseUrlFor(session),
					},
					cancellation,
				)) ?? false
			);
		}

		return (
			api?.mergePullRequest(
				this,
				toTokenWithInfo(this.id, session),
				id,
				headRefSha,
				{
					mergeMethod: options?.mergeMethod,
					baseUrl: this.apiBaseUrlFor(session),
				},
				cancellation,
			) ?? false
		);
	}

	/**
	 * Adds the pull request to its merge queue, expecting the head it was read with. A pull request without a node id
	 * or head (a row from a read that didn't select them) can't be queued safely, so it fails as `unknown`.
	 */
	protected override async enqueueProviderPullRequest(
		session: ProviderAuthenticationSession,
		pr: PullRequest,
		cancellation?: AbortSignal,
	): Promise<PullRequestMergeQueueActionResult> {
		const id = pr.nodeId;
		const headRefSha = pr.refs?.head?.sha;
		if (id == null || headRefSha == null) {
			return { status: 'failed', reason: 'unknown', message: 'Missing the pull request node id or head' };
		}

		const api = await this.authenticationService.apis.github;
		if (api == null) return { status: 'failed', reason: 'unsupported' };

		return api.enqueuePullRequest(
			this,
			toTokenWithInfo(this.id, session),
			id,
			headRefSha,
			{ baseUrl: this.apiBaseUrlFor(session) },
			cancellation,
		);
	}

	protected override async dequeueProviderPullRequest(
		session: ProviderAuthenticationSession,
		pr: PullRequest,
		cancellation?: AbortSignal,
	): Promise<PullRequestMergeQueueActionResult> {
		const id = pr.nodeId;
		if (id == null) return { status: 'failed', reason: 'unknown', message: 'Missing the pull request node id' };

		const api = await this.authenticationService.apis.github;
		if (api == null) return { status: 'failed', reason: 'unsupported' };

		return api.dequeuePullRequest(
			this,
			toTokenWithInfo(this.id, session),
			id,
			{ baseUrl: this.apiBaseUrlFor(session) },
			cancellation,
		);
	}

	protected override async getProviderCurrentAccount(
		session: ProviderAuthenticationSession,
		options?: { avatarSize?: number },
	): Promise<Account | undefined> {
		return (await this.authenticationService.apis.github)?.getCurrentAccount(
			this,
			toTokenWithInfo(this.id, session),
			{
				...options,
				baseUrl: this.apiBaseUrlFor(session),
			},
		);
	}

	protected override getProviderPullRequestIdentityFromMaybeUrl(search: string): PullRequestUrlIdentity | undefined {
		return getGitHubPullRequestIdentityFromMaybeUrl(search, this.id);
	}
}

export class GitHubIntegration extends GitHubIntegrationBase<GitCloudHostIntegrationId.GitHub> {
	readonly authProvider = authProvider;
	readonly id = GitCloudHostIntegrationId.GitHub;
	protected readonly key = this.id;
	readonly name: string = 'GitHub';
	get domain(): string {
		return metadata.domain;
	}

	getIssueLinks(
		options: IssueLinksOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinksResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueLinks(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writeIssueLink(
		options: IssueLinkWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueLinkWriteResult> {
		return this.withRelationshipSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueLink(options, credentials),
		);
	}

	getClosingReferences(
		options: ClosingReferencesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferencesResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getClosingReferences(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writeClosingReference(
		options: ClosingReferenceWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<ClosingReferenceWriteResult> {
		return this.withRelationshipSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeClosingReference(options, credentials),
		);
	}

	getLinkedBranches(
		options: LinkedBranchesOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchesResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getLinkedBranches(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	prepareLinkedBranch(
		options: LinkedBranchPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchPrepareResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.prepareLinkedBranch(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writeLinkedBranch(
		options: LinkedBranchWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<LinkedBranchWriteResult> {
		return this.withRelationshipSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeLinkedBranch(options, credentials),
		);
	}

	getIssueParticipants(
		options: IssueParticipantsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueParticipantsResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueParticipants(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	getIssueActivity(
		options: IssueActivityOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueActivityResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueActivity(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	getIssueArtifacts(
		options: IssueArtifactsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactsResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueArtifacts(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	getIssueArtifact(
		options: IssueArtifactOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.getIssueArtifact(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	prepareIssueArtifact(
		options: IssueArtifactPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactPrepareResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials, proof) => {
				const result = await api.prepareIssueArtifact(options, credentials);
				return result.ok ? { ...result, connectionProof: proof } : result;
			},
		);
	}

	writeIssueArtifact(
		options: IssueArtifactWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueArtifactWriteResult> {
		return this.withRelationshipSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueArtifact(options, credentials),
		);
	}

	getIssueReactions(
		options: IssueReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionsResult> {
		return this.withRelationshipSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getIssueReactions(options, credentials),
		);
	}

	prepareIssueReaction(
		options: IssueReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueReactionPrepareResult> {
		return this.withRelationshipSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueReaction(options, credentials),
			{ captureConnectionProof: captureConnectionProof },
		);
	}

	writeIssueReaction(
		options: IssueReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueReactionWriteResult> {
		return this.withRelationshipSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueReaction(options, credentials),
		);
	}

	getIssueNotifications(
		options: IssueNotificationsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationsResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.getIssueNotifications(options, credentials),
			captureConnectionProof,
		);
	}

	prepareIssueNotification(
		options: IssueNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueNotificationPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueNotification(options, credentials),
			captureConnectionProof,
		);
	}

	writeIssueNotification(
		options: IssueNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueNotificationWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueNotification(options, credentials),
		);
	}

	getIssueCommentModeration(
		options: IssueCommentModerationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getIssueCommentModeration(options, credentials),
		);
	}

	prepareIssueCommentModeration(
		options: IssueCommentModerationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueCommentModerationPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueCommentModeration(options, credentials),
			captureConnectionProof,
		);
	}

	writeIssueCommentModeration(
		options: IssueCommentModerationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueCommentModerationWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueCommentModeration(options, credentials),
		);
	}

	getIssueTransfer(
		options: IssueTransferOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getIssueTransfer(options, credentials),
		);
	}

	prepareIssueTransfer(
		options: IssueTransferPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueTransferPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueTransfer(options, credentials),
			captureConnectionProof,
		);
	}

	writeIssueTransfer(
		options: IssueTransferWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		claim?: () => IssueTransferWriteResult | undefined,
	): Promise<IssueTransferWriteResult> {
		return this.withViewerIssueSession(
			options,
			true,
			isHostSessionCurrent,
			captureCurrency,
			async (api, credentials) => claim?.() ?? api.writeIssueTransfer(options, credentials),
		);
	}

	async verifyIssueSession(
		options: IssueRelationshipConnection,
		isHostSessionCurrent?: () => boolean,
	): Promise<boolean> {
		try {
			const selected = await this.getIssueSession(options, isHostSessionCurrent);
			return selected.ok && (await selected.isSessionCurrent()) && selected.isCurrent();
		} catch {
			return false;
		}
	}

	resolveTransferredIssue(
		options: IssueTransferResolveOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueTransferResolveResult> {
		return this.withRelationshipSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.resolveTransferredIssue(options, credentials),
		);
	}

	getIssueConversation(
		options: IssueConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getIssueConversation(options, credentials),
		);
	}

	prepareIssueConversation(
		options: IssueConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueConversationPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueConversation(options, credentials),
			captureConnectionProof,
		);
	}

	writeIssueConversation(
		options: IssueConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueConversationWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueConversation(options, credentials),
		);
	}

	getPullRequestReactions(
		options: PullRequestReactionsOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionsResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getPullRequestReactions(options, credentials),
		);
	}

	preparePullRequestReaction(
		options: PullRequestReactionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestReactionPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.preparePullRequestReaction(options, credentials),
			captureConnectionProof,
		);
	}

	writePullRequestReaction(
		options: PullRequestReactionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestReactionWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writePullRequestReaction(options, credentials),
		);
	}

	getPullRequestConversation(
		options: PullRequestConversationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getPullRequestConversation(options, credentials),
		);
	}

	preparePullRequestConversation(
		options: PullRequestConversationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestConversationPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.preparePullRequestConversation(options, credentials),
			captureConnectionProof,
		);
	}

	writePullRequestConversation(
		options: PullRequestConversationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestConversationWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writePullRequestConversation(options, credentials),
		);
	}

	getPullRequestNotification(
		options: PullRequestNotificationOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getPullRequestNotification(options, credentials),
		);
	}

	preparePullRequestNotification(
		options: PullRequestNotificationPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<PullRequestNotificationPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.preparePullRequestNotification(options, credentials),
			captureConnectionProof,
		);
	}

	writePullRequestNotification(
		options: PullRequestNotificationWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<PullRequestNotificationWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writePullRequestNotification(options, credentials),
		);
	}

	getIssueSubscription(
		options: IssueSubscriptionOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionResult> {
		return this.withViewerIssueSession(options, false, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.getIssueSubscription(options, credentials),
		);
	}

	prepareIssueSubscription(
		options: IssueSubscriptionPrepareOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
		captureConnectionProof?: (proof: string) => void,
	): Promise<IssueSubscriptionPrepareResult> {
		return this.withViewerIssueSession(
			options,
			false,
			isHostSessionCurrent,
			captureCurrency,
			(api, credentials) => api.prepareIssueSubscription(options, credentials),
			captureConnectionProof,
		);
	}

	writeIssueSubscription(
		options: IssueSubscriptionWriteOptions,
		isHostSessionCurrent?: () => boolean,
		captureCurrency?: CaptureRelationshipCurrency,
	): Promise<IssueSubscriptionWriteResult> {
		return this.withViewerIssueSession(options, true, isHostSessionCurrent, captureCurrency, (api, credentials) =>
			api.writeIssueSubscription(options, credentials),
		);
	}

	private async withViewerIssueSession<T extends ViewerIssueResult>(
		options: IssueRelationshipConnection & { expectedViewerId?: string },
		write: boolean,
		isHostSessionCurrent: (() => boolean) | undefined,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		run: (api: ProvidersApi['githubRelationships'], credentials: GitHubIssueRelationshipOptions) => Promise<T>,
		captureConnectionProof?: (proof: string) => void,
	): Promise<T | IssueRelationshipFailure> {
		let proof: string | undefined;
		const result = await this.withRelationshipSession(options, write, isHostSessionCurrent, captureCurrency, run, {
			captureConnectionProof: value => {
				proof = value;
			},
		});
		if (!result.ok) return result;

		const unchanged = 'unchanged' in result && result.unchanged;
		if (
			(options.expectedLogin !== undefined &&
				result.viewer.login.toLowerCase() !== options.expectedLogin.toLowerCase()) ||
			('items' in result &&
				options.expectedViewerId !== undefined &&
				result.viewer.nodeId !== options.expectedViewerId)
		) {
			if (!write) return { ok: false, reason: 'no-connection' };

			return unchanged
				? { ok: false, reason: 'no-connection', mutationDispatched: false, outcome: 'not-sent' }
				: { ok: false, reason: 'unknown', outcome: 'unconfirmed' };
		}

		if (!unchanged && proof != null && (!('status' in result) || result.status === 'ready')) {
			captureConnectionProof?.(proof);
		}
		return result;
	}

	async withIssueSelectionSession<T extends { ok: true } | { ok: false; reason: string }>(
		options: IssueRelationshipConnection & { expectedLogin: string },
		isHostSessionCurrent: () => boolean,
		captureCurrency: CaptureRelationshipCurrency | undefined,
		run: (api: {
			clonePrefill: ReadIssueClone;
			templates: (input: { owner: string; repo: string }) => Promise<GitHubIssueTemplatesResult>;
			statuses: GitHubIssueStatuses;
			fields: GitHubIssueFields;
			types: GitHubIssueTypes;
		}) => Promise<T>,
	): Promise<T | Extract<IssueWriteResult, { ok: false }>> {
		return this.withSelectionSession(
			options,
			isHostSessionCurrent,
			captureCurrency,
			({ github, providers, token, proof, isCurrent, isSessionCurrent, onUnauthorized, beforeDispatch }) => {
				return run({
					clonePrefill: input =>
						providers.getIssueClonePrefill(input, options.expectedLogin, {
							token: token.accessToken,
							isSessionCurrent: isSessionCurrent,
							isSessionCurrentNow: isCurrent,
							onUnauthorized: onUnauthorized,
						}),
					templates: input => github.getIssueTemplates(this, token, input, onUnauthorized),
					statuses: new GitHubIssueStatuses(
						proof,
						isSessionCurrent,
						input => providers.readGitHubIssueStatus(token.accessToken, input),
						input => providers.mutateGitHubIssueStatus(token.accessToken, input, beforeDispatch),
					),
					fields: new GitHubIssueFields(
						proof,
						isSessionCurrent,
						input => github.getIssueFieldTarget(this, token, input, onUnauthorized),
						providers.getGitHubIssueFieldApi(token.accessToken, beforeDispatch),
					),
					types: new GitHubIssueTypes(
						proof,
						isSessionCurrent,
						(input, checkPermission) =>
							github.getIssueType(this, token, input, checkPermission, onUnauthorized),
						id => providers.getGitHubIssueTypes(token.accessToken, id),
						(issueId, typeId) =>
							providers.writeGitHubIssueType(token.accessToken, issueId, typeId, beforeDispatch),
					),
				});
			},
		);
	}

	protected override apiBaseUrlFor(_session: ProviderAuthenticationSession): string | undefined {
		// Undefined on purpose: omitting it is what selects `@gitkraken/provider-apis`' cloud endpoints, so cloud
		// passes nothing and only GHE passes its instance base.
		return undefined;
	}

	override access(): Promise<boolean> {
		// Always allow GitHub cloud integration access
		return Promise.resolve(true);
	}

	// This is a special case for GitHub because we use VSCode's GitHub session, and it can be disconnected
	// outside of the extension.
	override async refresh(): Promise<void> {
		const authProvider = await this.authenticationService.get(this.authProvider.id);
		const session = await authProvider.getSession(this.authProviderDescriptor);
		if (session == null && this.maybeConnected) {
			void this.disconnect({ silent: true });
		} else {
			void this.resyncSessionIfTokenChanged(session?.accessToken);
		}
	}
}

export class GitHubEnterpriseIntegration extends GitHubIntegrationBase<GitSelfManagedHostIntegrationId.CloudGitHubEnterprise> {
	readonly authProvider = cloudEnterpriseAuthProvider;
	readonly id = GitSelfManagedHostIntegrationId.CloudGitHubEnterprise;
	protected readonly key;
	readonly name = 'GitHub Enterprise';
	get domain(): string {
		return this._domain;
	}

	private readonly _removedSessions = new WeakSet<ProviderAuthenticationSession>();

	getCachedPullRequestScope(remoteUrl: string): IntegrationCacheDescriptor | undefined {
		const session = this._session;
		if (
			!session?.accessToken ||
			this.connectionExpired === true ||
			this._removedSessions.has(session) ||
			session.id !==
				this.authenticationService.getPrimaryConnectionId(this.authProvider.id, this.authProviderDescriptor)
		) {
			return undefined;
		}

		const descriptor = this.getPullRequestCacheDescriptor(session);
		const { installationOrigin } = descriptor;
		if (installationOrigin == null) return undefined;

		const [scheme, domain, path] = parseGitRemoteUrl(remoteUrl);
		if (!domain || !path) return undefined;

		if (isWebRemoteScheme(scheme)) {
			return URL.parse(remoteUrl)?.origin === installationOrigin ? descriptor : undefined;
		}
		if (scheme != null && scheme !== 'ssh://') return undefined;

		const hostname = scheme === 'ssh://' ? URL.parse(remoteUrl)?.hostname : domain;
		return areDomainsOnSameHostname(hostname, installationOrigin) ? descriptor : undefined;
	}

	override onSessionsRemoving(connectionId?: string, cloud?: boolean): void {
		const session = this._session;
		if (
			session != null &&
			(connectionId == null || connectionId === session.id) &&
			(cloud == null || cloud === session.cloud)
		) {
			this._removedSessions.add(session);
		}

		super.onSessionsRemoving(connectionId, cloud);
	}

	protected override apiBaseUrlFor(session: ProviderAuthenticationSession): string {
		return this.getSelfManagedApiBaseUrl(session);
	}

	protected override getPullRequestCacheDescriptor(
		session: ProviderAuthenticationSession,
	): IntegrationCacheDescriptor {
		try {
			return {
				id: this.id,
				domain: this.domain,
				maybeConnected: true,
				installationOrigin: new URL(this.apiBaseUrlFor(session)).origin,
				sessionFingerprint: this.getSessionFingerprint(session),
			};
		} catch {
			return this;
		}
	}

	constructor(
		ctx: IntegrationServiceContext,
		authenticationService: IntegrationAuthenticationService,
		getProvidersApi: () => Promise<ProvidersApi>,
		didChangeConnection: Emitter<IntegrationConnectionChangeEvent>,
		private readonly _domain: string,
	) {
		super(ctx, authenticationService, getProvidersApi, didChangeConnection);
		this.key = `${this.id}:${this.domain}` as const;
	}
}
