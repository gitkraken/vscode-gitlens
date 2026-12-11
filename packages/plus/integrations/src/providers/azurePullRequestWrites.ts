import { Logger } from '@gitlens/utils/logger.js';
import type {
	AzurePullRequestCreateCapabilityOptions,
	AzurePullRequestCreateCapabilityResult,
	AzurePullRequestDraftTransition,
	AzurePullRequestMergeStrategy,
	AzurePullRequestRepository,
	AzurePullRequestReviewerVote,
	AzurePullRequestWriteFailure,
	AzurePullRequestWriteOptions,
	AzurePullRequestWriteResult,
	AzurePullRequestWriteTargetResult,
	AzureServerPullRequestWriteOptions,
	AzureServerPullRequestWriteScope,
	AzureWrittenPullRequest,
} from '../models/azurePullRequestWrites.js';
import type { AzurePullRequest, AzureRepository } from './azure/models.js';
import { encodeAzurePathSegment, getAzurePullRequestWebUrl } from './azure/models.js';
import {
	getAzureWriteOrganizations,
	getAzureWriteProfile,
	isAzureGuid,
	verifyAzureServerCollection,
} from './azure/writeIdentity.js';
import {
	AzurePullRequestWriteError,
	toAzurePullRequestPolicyFailure,
	toAzurePullRequestWriteFailure,
} from './azurePullRequestWriteErrors.js';
import { isWorkItemWriteScope } from './azureWorkItemWriteErrors.js';
import type { ProviderRequestFunction } from './models.js';
import { isCommitSha, isPositiveInt32, isWriteIdentifier, sameIdentifier } from './utils/writeInputs.js';

const azureBaseUrl = 'https://dev.azure.com';
const gitSecurityNamespace = '2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87';
const pullRequestContribute = '16384';
const branchRefPrefix = 'refs/heads/';
const mergeStrategyPolicyId = 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab';
const strategySettings = {
	noFastForward: 'allowNoFastForward',
	squash: 'allowSquash',
	rebase: 'allowRebase',
	rebaseMerge: 'allowRebaseMerge',
} as const;
const mergeStrategies: AzurePullRequestMergeStrategy[] = ['noFastForward', 'squash', 'rebase', 'rebaseMerge'];
const pullRequestResource = {
	id: '9946fd70-0d40-406e-b686-b4744cbbcc37',
	area: 'git',
	resourceName: 'pullRequests',
	routeTemplate: '{project}/_apis/{area}/repositories/{repositoryId}/{resource}/{pullRequestId}',
};
// KEEP: list a Server draft profile only after a real installation reporting it confirmed each action.
const serverDraftProfiles: Record<string, { resourceVersion: number; actions: readonly DraftAction[] } | undefined> = {
	'6.0': { resourceVersion: 1, actions: ['create', 'publish', 'convert-to-draft'] },
};

type MergePolicy = {
	isEnabled?: boolean;
	isDeleted?: boolean;
	isBlocking?: boolean;
	settings?: Partial<Record<(typeof strategySettings)[AzurePullRequestMergeStrategy] | 'useSquashMerge', boolean>>;
};

type CompletionCapability = Extract<AzurePullRequestWriteTargetResult, { ok: true }>['capabilities']['complete'];
type WriteOptions = AzurePullRequestWriteOptions | AzureServerPullRequestWriteOptions;
type CompletionOptions = Extract<WriteOptions, { action: 'complete' }>;
type FailureReason = AzurePullRequestWriteFailure['reason'];
type PullRequestSnapshot = Omit<AzureWrittenPullRequest, 'state'> & {
	state: AzureWrittenPullRequest['state'] | undefined;
};
type WriteStatus = Extract<AzurePullRequestWriteResult, { ok: true }>['status'];
type DraftAction = 'create' | AzurePullRequestDraftTransition['action'];
type ServerDraftSupport = { actions: readonly DraftAction[]; unavailable: FailureReason };

function isPathSegment(value: unknown): value is string {
	return isWriteIdentifier(value) && value !== '.' && value !== '..' && !value.includes('/') && !value.includes('\\');
}

function isBranchRef(ref: unknown): ref is string {
	return (
		typeof ref === 'string' &&
		ref.startsWith(branchRefPrefix) &&
		ref.length > branchRefPrefix.length &&
		![...ref].some(character => character <= ' ' || '~^:?*[\\\x7f'.includes(character)) &&
		!ref.includes('..') &&
		!ref.includes('@{') &&
		!ref.endsWith('.') &&
		ref.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
	);
}

export function isAzurePullRequestScope(
	options: AzurePullRequestCreateCapabilityOptions | AzureServerPullRequestWriteScope,
): boolean {
	if (options.providerId === 'azure-devops-server') {
		return isWorkItemWriteScope(options) && isPathSegment(options.repository);
	}

	return (
		(options.providerId === undefined || options.providerId === 'azureDevOps') &&
		isWriteIdentifier(options.connectionId) &&
		typeof options.organization === 'string' &&
		/^[a-z0-9][a-z0-9-]*$/i.test(options.organization) &&
		isPathSegment(options.project) &&
		isPathSegment(options.repository) &&
		(options.expectedAccountId === undefined || isWriteIdentifier(options.expectedAccountId))
	);
}

function isTitle(title: unknown): title is string {
	return typeof title === 'string' && title.trim().length > 0;
}

function isDescription(description: unknown): boolean {
	return description === undefined || (typeof description === 'string' && description.length <= 4000);
}

function isReviewerVote(value: AzurePullRequestReviewerVote): boolean {
	return isAzureGuid(value?.reviewerId) && [-10, -5, 5, 10].includes(value.vote);
}

function getReviewerVotes(raw: AzurePullRequest): AzurePullRequestReviewerVote[] | undefined {
	if (!Array.isArray(raw.reviewers)) return undefined;

	const votes: AzurePullRequestReviewerVote[] = [];
	const ids = new Set<string>();
	for (const reviewer of raw.reviewers) {
		if (!isAzureGuid(reviewer?.id) || reviewer.vote == null) return undefined;

		const id = reviewer.id.toLowerCase();
		if (ids.has(id)) return undefined;

		ids.add(id);
		if (reviewer.vote === 0) continue;

		const vote = { reviewerId: id, vote: reviewer.vote };
		if (!isReviewerVote(vote)) return undefined;

		votes.push(vote);
	}
	return votes.sort((a, b) => a.reviewerId.localeCompare(b.reviewerId));
}

function sameVotes(
	actual: readonly AzurePullRequestReviewerVote[],
	expected: readonly AzurePullRequestReviewerVote[],
): boolean {
	return (
		actual.length === expected.length &&
		actual.every((vote, i) => vote.reviewerId === expected[i].reviewerId && vote.vote === expected[i].vote)
	);
}

export function isAzurePullRequestWrite(options: WriteOptions): boolean {
	if (
		(options.providerId !== undefined &&
			options.providerId !== 'azureDevOps' &&
			options.providerId !== 'azure-devops-server') ||
		!isAzureGuid(options.projectId) ||
		!isAzureGuid(options.repositoryId) ||
		!isWriteIdentifier(options.expectedAccountId)
	) {
		return false;
	}

	if (options.action === 'create') {
		return (
			(options.draft === undefined || typeof options.draft === 'boolean') &&
			isBranchRef(options.sourceRef) &&
			isBranchRef(options.targetRef) &&
			options.sourceRef !== options.targetRef &&
			isTitle(options.title) &&
			isDescription(options.description)
		);
	}

	if (!isPositiveInt32(options.number)) return false;

	switch (options.action) {
		case 'publish':
		case 'convert-to-draft':
			return (
				options.expectedVoteEffect === (options.action === 'publish' ? 'preserve' : 'clear') &&
				Array.isArray(options.expectedReviewerVotes) &&
				options.expectedReviewerVotes.every(isReviewerVote)
			);
		case 'edit':
			return (
				(options.title !== undefined || options.description !== undefined) &&
				(options.title === undefined || isTitle(options.title)) &&
				isDescription(options.description)
			);
		case 'abandon':
		case 'reactivate':
			return true;
		case 'complete':
			return (
				mergeStrategies.includes(options.strategy) &&
				isBranchRef(options.expectedSourceRef) &&
				isBranchRef(options.expectedTargetRef) &&
				options.expectedSourceRef !== options.expectedTargetRef &&
				isCommitSha(options.expectedSourceSha) &&
				isCommitSha(options.expectedTargetSha)
			);
		default:
			return false;
	}
}

async function getServerDraftSupport(
	request: ProviderRequestFunction,
	headers: { Authorization: string },
	collectionUrl: string,
	apiVersion: string,
): Promise<ServerDraftSupport> {
	const profile = serverDraftProfiles[apiVersion];
	if (profile == null) return { actions: [], unavailable: 'unsupported' };

	try {
		const { body } = await request<{ value?: Record<string, unknown>[] }>({
			url: `${collectionUrl}/_apis/git`,
			method: 'OPTIONS',
			headers: headers,
			redirect: 'error',
		});
		if (!Array.isArray(body?.value)) return { actions: [], unavailable: 'unknown' };

		const locations = body.value.filter(location => sameIdentifier(location?.id, pullRequestResource.id));
		const location = locations.length === 1 ? locations[0] : undefined;
		const matches =
			location?.area === pullRequestResource.area &&
			location.resourceName === pullRequestResource.resourceName &&
			location.routeTemplate === pullRequestResource.routeTemplate &&
			location.releasedVersion === apiVersion &&
			location.resourceVersion === profile.resourceVersion;
		return { actions: matches ? profile.actions : [], unavailable: 'unsupported' };
	} catch (ex) {
		return { actions: [], unavailable: toAzurePullRequestWriteFailure(ex).reason };
	}
}

function allowsStrategy(policy: MergePolicy, strategy: AzurePullRequestMergeStrategy): boolean {
	const settings = policy.settings;
	if (settings == null) return false;
	if (mergeStrategies.some(type => settings[strategySettings[type]] != null)) {
		return settings[strategySettings[strategy]] === true;
	}

	return (
		(strategy === 'squash' && settings.useSquashMerge === true) ||
		(strategy === 'noFastForward' && settings.useSquashMerge === false)
	);
}

function getCompletionRefFailure(
	options: CompletionOptions,
	pullRequest: AzureWrittenPullRequest,
): FailureReason | undefined {
	if (
		pullRequest.sourceRef !== options.expectedSourceRef ||
		!sameIdentifier(pullRequest.sourceSha, options.expectedSourceSha)
	) {
		return 'source-changed';
	}
	if (pullRequest.targetRef !== options.expectedTargetRef) return 'target-changed';

	return undefined;
}

function getCompletionStateFailure(raw: AzurePullRequest): FailureReason | undefined {
	if (raw.forkSource != null) return 'unsupported';
	if (raw.isDraft) return 'policy-blocked';
	if (raw.status !== 'active') return 'conflict';
	if (raw.mergeStatus === 'queued') return 'unknown';

	return undefined;
}

function getMergePreviewFailure(raw: AzurePullRequest, targetSha: string): FailureReason | undefined {
	if (raw.mergeStatus !== 'conflicts' && raw.mergeStatus !== 'failure') return undefined;

	const previewTargetSha = raw.lastMergeTargetCommit?.commitId;
	if (!isCommitSha(previewTargetSha)) return 'unknown';
	if (!sameIdentifier(previewTargetSha, targetSha)) return undefined;

	return raw.mergeStatus === 'conflicts' ? 'conflict' : 'unknown';
}

function getReportedMergeFailure(
	raw: AzurePullRequest,
	sensitiveValues: readonly string[],
): AzurePullRequestWriteFailure | undefined {
	switch (raw.mergeStatus) {
		case 'rejectedByPolicy':
			return toAzurePullRequestPolicyFailure({ message: raw.mergeFailureMessage }, sensitiveValues);
		case 'conflicts':
			return { ok: false, reason: 'conflict' };
		case 'failure':
			return { ok: false, reason: 'unknown' };
		default:
			return undefined;
	}
}

export class AzurePullRequestWriter {
	static async connect(
		request: ProviderRequestFunction,
		credential: { accessToken: string; accountsAuthorization: string; gitAuthorization: string },
		options: AzurePullRequestCreateCapabilityOptions,
		isSessionCurrent: () => Promise<boolean>,
	): Promise<AzurePullRequestWriter> {
		const { body: profile } = await getAzureWriteProfile(request, credential.accessToken);
		const accountId = profile?.id;
		if (
			!isWriteIdentifier(accountId) ||
			(options.expectedAccountId !== undefined && !sameIdentifier(accountId, options.expectedAccountId))
		) {
			throw new AzurePullRequestWriteError('no-connection');
		}

		const { body: accounts } = await getAzureWriteOrganizations(
			request,
			credential.accountsAuthorization,
			accountId,
		);
		if (!Array.isArray(accounts?.value)) throw new AzurePullRequestWriteError('unknown');

		const organization = accounts.value.find(account =>
			sameIdentifier(account?.accountName, options.organization),
		)?.accountName;
		if (organization == null) throw new AzurePullRequestWriteError('not-found');

		const headers = { Authorization: credential.gitAuthorization };
		const { body: repo } = await request<AzureRepository>({
			url: `${azureBaseUrl}/${organization}/${encodeAzurePathSegment(options.project)}/_apis/git/repositories/${encodeAzurePathSegment(options.repository)}?api-version=7.1`,
			headers: headers,
			redirect: 'error',
		});
		if (
			!isAzureGuid(repo?.id) ||
			!isAzureGuid(repo.project?.id) ||
			!isPathSegment(repo.name) ||
			!isPathSegment(repo.project.name) ||
			!sameIdentifier(isAzureGuid(options.repository) ? repo.id : repo.name, options.repository) ||
			!sameIdentifier(isAzureGuid(options.project) ? repo.project.id : repo.project.name, options.project)
		) {
			throw new AzurePullRequestWriteError('not-found');
		}
		if (repo.isDisabled || repo.isInMaintenance) throw new AzurePullRequestWriteError('unsupported');

		return new AzurePullRequestWriter(
			request,
			headers,
			accountId,
			{
				organization: organization,
				projectId: repo.project.id,
				projectName: repo.project.name,
				repositoryId: repo.id,
				repositoryName: repo.name,
			},
			isSessionCurrent,
		);
	}

	static async connectServer(
		request: ProviderRequestFunction,
		authorization: string,
		options: AzureServerPullRequestWriteScope,
		route: { collectionUrl: string; collectionBaseUrl: string },
		resolveApiVersion: () => Promise<string | undefined>,
		isSessionCurrent: () => Promise<boolean>,
	): Promise<AzurePullRequestWriter> {
		const headers = { Authorization: authorization };
		const collection = await verifyAzureServerCollection(request, headers, route.collectionUrl, options);
		if (typeof collection === 'string') throw new AzurePullRequestWriteError(collection);

		const apiVersion = await resolveApiVersion();
		if (apiVersion == null) throw new AzurePullRequestWriteError('unsupported');

		const [{ body: repo }, drafts] = await Promise.all([
			request<AzureRepository>({
				url: `${route.collectionUrl}/${options.projectId}/_apis/git/repositories/${encodeAzurePathSegment(options.repository)}?api-version=${apiVersion}`,
				headers: headers,
				redirect: 'error',
			}),
			getServerDraftSupport(request, headers, route.collectionUrl, apiVersion),
		]);
		if (
			!isAzureGuid(repo?.id) ||
			!sameIdentifier(repo.project?.id, options.projectId) ||
			!sameIdentifier(isAzureGuid(options.repository) ? repo.id : repo.name, options.repository) ||
			!isPathSegment(repo.name) ||
			!isPathSegment(repo.project.name)
		) {
			throw new AzurePullRequestWriteError('not-found');
		}
		if (repo.isDisabled || repo.isInMaintenance) throw new AzurePullRequestWriteError('unsupported');

		return new AzurePullRequestWriter(
			request,
			headers,
			collection.accountId,
			{
				organization: collection.name,
				projectId: repo.project.id,
				projectName: repo.project.name,
				repositoryId: repo.id,
				repositoryName: repo.name,
				server: {
					providerId: options.providerId,
					connectionId: options.connectionId,
					baseUrl: options.baseUrl,
					collectionUrl: route.collectionUrl,
					organizationId: collection.id,
				},
			},
			isSessionCurrent,
			route.collectionBaseUrl,
			apiVersion,
			drafts,
		);
	}

	private readonly collectionUrl: string;
	private readonly gitApiUrl: string;
	private readonly repoUrl: string;
	private readonly errorRedactions: readonly string[];

	private constructor(
		private readonly request: ProviderRequestFunction,
		private readonly headers: { Authorization: string },
		private readonly accountId: string,
		private readonly repository: AzurePullRequestRepository,
		private readonly isSessionCurrent: () => Promise<boolean>,
		private readonly baseUrl: string = azureBaseUrl,
		private readonly apiVersion: string = '7.1',
		private readonly serverDrafts?: ServerDraftSupport,
	) {
		const authorization = headers.Authorization;
		const credential = authorization.startsWith('Basic ')
			? atob(authorization.slice(6)).split(':').slice(1).join(':')
			: authorization.replace(/^Bearer /, '');
		this.errorRedactions = [
			authorization,
			authorization.slice(authorization.indexOf(' ') + 1),
			credential,
			accountId,
		];
		this.collectionUrl = `${baseUrl}/${encodeAzurePathSegment(repository.organization)}`;
		this.gitApiUrl = `${this.collectionUrl}/${repository.projectId}/_apis/git`;
		this.repoUrl = `${this.gitApiUrl}/repositories/${repository.repositoryId}`;
	}

	private getDraftSupportFailure(action: DraftAction): AzurePullRequestWriteFailure | undefined {
		return this.serverDrafts == null || this.serverDrafts.actions.includes(action)
			? undefined
			: { ok: false, reason: this.serverDrafts.unavailable };
	}

	private async getDraftPermissionFailure(action: DraftAction): Promise<AzurePullRequestWriteFailure | undefined> {
		const unavailable = this.getDraftSupportFailure(action);
		if (unavailable != null) return unavailable;

		const { projectId, repositoryId } = this.repository;
		const query = new URLSearchParams({
			tokens: `repoV2/${projectId}/${repositoryId}`,
			alwaysAllowAdministrators: 'false',
			'api-version': this.apiVersion,
		});
		try {
			const { body } = await this.request<{ value?: unknown[] }>({
				url: `${this.collectionUrl}/_apis/permissions/${gitSecurityNamespace}/${pullRequestContribute}?${query.toString()}`,
				headers: this.headers,
				redirect: 'error',
			});
			if (!Array.isArray(body?.value) || body.value.length !== 1 || typeof body.value[0] !== 'boolean') {
				return { ok: false, reason: 'unknown' };
			}
			return body.value[0] ? undefined : { ok: false, reason: 'forbidden' };
		} catch (ex) {
			return toAzurePullRequestWriteFailure(ex);
		}
	}

	async getCreateCapability(): Promise<AzurePullRequestCreateCapabilityResult> {
		const failure = await this.getDraftPermissionFailure('create');
		return {
			ok: true,
			accountId: this.accountId,
			repository: this.repository,
			...(failure == null
				? { supportsDraft: true }
				: this.repository.server != null && { draftUnavailableReason: failure.reason }),
		};
	}

	private async getOrganizationUserId(): Promise<string | AzurePullRequestWriteFailure> {
		if (this.repository.server != null) return this.accountId;

		try {
			const { body } = await this.request<{ authenticatedUser?: { id?: unknown } }>({
				url: `${this.collectionUrl}/_apis/connectionData`,
				headers: this.headers,
				redirect: 'error',
			});
			const id = body?.authenticatedUser?.id;
			return isAzureGuid(id) ? id : { ok: false, reason: 'unknown' };
		} catch (ex) {
			return toAzurePullRequestWriteFailure(ex);
		}
	}

	private getDraftTransition(
		viewerId: string,
		raw: AzurePullRequest,
		pr: AzureWrittenPullRequest,
	): AzurePullRequestDraftTransition | AzurePullRequestWriteFailure {
		if (pr.isDraft == null || pr.reviewerVotes == null || !isAzureGuid(raw.createdBy?.id)) {
			return { ok: false, reason: 'unsupported' };
		}
		if (raw.status !== 'active') return { ok: false, reason: 'conflict' };
		if (!sameIdentifier(raw.createdBy.id, viewerId)) return { ok: false, reason: 'forbidden' };
		// KEEP: Server publish is confirmed only from a draft whose reviewers hold no vote.
		if (this.repository.server != null && pr.isDraft && pr.reviewerVotes.length > 0) {
			return { ok: false, reason: 'unsupported' };
		}

		return pr.isDraft
			? { action: 'publish', voteEffect: 'preserve' }
			: { action: 'convert-to-draft', voteEffect: 'clear' };
	}

	private async resolveDraftTransition(
		raw: AzurePullRequest,
		pr: AzureWrittenPullRequest,
	): Promise<AzurePullRequestDraftTransition | FailureReason | undefined> {
		if (raw.status !== 'active') return undefined;
		if (pr.isDraft == null || pr.reviewerVotes == null) {
			return this.getDraftSupportFailure('publish')?.reason ?? 'unsupported';
		}

		const [viewerId, failure] = await Promise.all([
			this.getOrganizationUserId(),
			this.getDraftPermissionFailure(pr.isDraft ? 'publish' : 'convert-to-draft'),
		]);
		if (failure != null) return failure.reason;
		if (typeof viewerId !== 'string') return viewerId.reason;

		const transition = this.getDraftTransition(viewerId, raw, pr);
		return 'action' in transition ? transition : transition.reason;
	}

	async resolveTarget(number: number): Promise<AzurePullRequestWriteTargetResult> {
		if (!isPositiveInt32(number)) return { ok: false, reason: 'invalid-input' };

		const { raw, pullRequest } = await this.readPullRequest(number);
		const state = raw.status;
		const [completion, transition] = await Promise.all([
			this.getCompletionTarget(raw, pullRequest),
			this.resolveDraftTransition(raw, pullRequest),
		]);
		const { capability, targetSha } = completion;
		return {
			ok: true,
			accountId: this.accountId,
			pullRequest: targetSha === undefined ? pullRequest : { ...pullRequest, targetSha: targetSha },
			capabilities: {
				...(typeof transition === 'object'
					? { draftTransition: transition }
					: this.repository.server != null && transition != null && { draftUnavailableReason: transition }),
				edit: state === 'active' || state === 'abandoned',
				abandon: state === 'active',
				reactivate: state === 'abandoned',
				complete: capability,
			},
		};
	}

	async write(options: WriteOptions): Promise<AzurePullRequestWriteResult> {
		if (options.action === 'create') {
			const failure =
				options.draft === true || (options.draft === false && this.repository.server != null)
					? await this.getDraftPermissionFailure('create')
					: undefined;
			if (failure != null) return failure;

			return this.save(options, {
				sourceRefName: options.sourceRef,
				targetRefName: options.targetRef,
				title: options.title,
				description: options.description,
				isDraft: options.draft,
			});
		}

		if (options.action === 'publish' || options.action === 'convert-to-draft') {
			const [viewerId, failure] = await Promise.all([
				this.getOrganizationUserId(),
				this.getDraftPermissionFailure(options.action),
			]);
			if (failure != null) return failure;
			if (typeof viewerId !== 'string') return viewerId;

			const current = await this.readPullRequest(options.number);
			const transition = this.getDraftTransition(viewerId, current.raw, current.pullRequest);
			if ('reason' in transition) return transition;

			const votes = current.pullRequest.reviewerVotes;
			if (
				transition.action !== options.action ||
				transition.voteEffect !== options.expectedVoteEffect ||
				votes == null ||
				!sameVotes(votes, options.expectedReviewerVotes)
			) {
				return { ok: false, reason: 'conflict' };
			}

			return this.save(options, { isDraft: options.action === 'convert-to-draft' });
		}

		const current = await this.readPullRequest(options.number);
		const state = current.raw.status;
		switch (options.action) {
			case 'edit':
				if (state === 'completed') return { ok: false, reason: 'conflict' };

				return this.save(options, { title: options.title, description: options.description });
			case 'abandon':
				if (state !== 'active') return { ok: false, reason: 'conflict' };

				return this.save(options, { status: 'abandoned' });
			case 'reactivate':
				if (state !== 'abandoned') return { ok: false, reason: 'conflict' };

				return this.save(options, { status: 'active' });
			case 'complete':
				return this.complete(options, current.raw, current.pullRequest);
		}
	}

	private async complete(
		options: CompletionOptions,
		raw: AzurePullRequest,
		pullRequest: AzureWrittenPullRequest,
	): Promise<AzurePullRequestWriteResult> {
		const failure = getCompletionRefFailure(options, pullRequest) ?? getCompletionStateFailure(raw);
		if (failure != null) return { ok: false, reason: failure };

		if (!this.supportedStrategies.includes(options.strategy)) return { ok: false, reason: 'unsupported' };

		const strategies = await this.getAllowedStrategies(options.expectedTargetRef);
		if (!strategies.includes(options.strategy)) return { ok: false, reason: 'policy-blocked' };

		const [source, target] = await this.readCompletionRefs(pullRequest);
		if (!sameIdentifier(source, options.expectedSourceSha)) return { ok: false, reason: 'source-changed' };
		if (!sameIdentifier(target, options.expectedTargetSha)) return { ok: false, reason: 'target-changed' };

		const latest = await this.readPullRequest(options.number);
		const latestFailure =
			getCompletionRefFailure(options, latest.pullRequest) ?? getCompletionStateFailure(latest.raw);
		if (latestFailure != null) return { ok: false, reason: latestFailure };

		const latestTarget = await this.readRef(options.expectedTargetRef);
		if (!sameIdentifier(latestTarget, options.expectedTargetSha)) {
			return { ok: false, reason: 'target-changed' };
		}

		const previewFailure = getMergePreviewFailure(latest.raw, options.expectedTargetSha);
		if (previewFailure != null) return { ok: false, reason: previewFailure };

		return this.save(options, {
			status: 'completed',
			completionOptions:
				this.apiVersion === '5.0'
					? { squashMerge: options.strategy === 'squash', bypassPolicy: false }
					: { mergeStrategy: options.strategy, bypassPolicy: false },
			lastMergeSourceCommit: { commitId: options.expectedSourceSha },
		});
	}

	private async getCompletionTarget(
		raw: AzurePullRequest,
		pullRequest: AzureWrittenPullRequest,
	): Promise<{ capability: CompletionCapability; targetSha?: string }> {
		const stateFailure = getCompletionStateFailure(raw);
		if (stateFailure != null) return { capability: { kind: 'unavailable', reason: stateFailure } };
		if (!pullRequest.sourceSha) return { capability: { kind: 'unavailable', reason: 'unknown' } };

		try {
			const strategies = await this.getAllowedStrategies(pullRequest.targetRef);
			if (!strategies.length) return { capability: { kind: 'unavailable', reason: 'policy-blocked' } };

			const [source, targetSha] = await this.readCompletionRefs(pullRequest);
			if (!sameIdentifier(source, pullRequest.sourceSha)) {
				return { capability: { kind: 'unavailable', reason: 'source-changed' }, targetSha: targetSha };
			}
			if (targetSha === undefined) return { capability: { kind: 'unavailable', reason: 'target-changed' } };

			const previewFailure = getMergePreviewFailure(raw, targetSha);
			return {
				capability:
					previewFailure === undefined
						? { kind: 'available', strategies: strategies }
						: { kind: 'unavailable', reason: previewFailure },
				targetSha: targetSha,
			};
		} catch (ex) {
			return { capability: { kind: 'unavailable', reason: toAzurePullRequestWriteFailure(ex).reason } };
		}
	}

	private readCompletionRefs(
		pullRequest: AzureWrittenPullRequest,
	): Promise<[string | undefined, string | undefined]> {
		return Promise.all([this.readRef(pullRequest.sourceRef), this.readRef(pullRequest.targetRef)]);
	}

	private get supportedStrategies(): AzurePullRequestMergeStrategy[] {
		return this.apiVersion === '5.0' ? ['noFastForward', 'squash'] : mergeStrategies;
	}

	private async getAllowedStrategies(ref: string): Promise<AzurePullRequestMergeStrategy[]> {
		const query = new URLSearchParams({
			'api-version': this.repository.server == null ? '7.1' : '5.0-preview.1',
			repositoryId: this.repository.repositoryId,
			refName: ref,
			policyType: mergeStrategyPolicyId,
		});
		let strategies = this.supportedStrategies.slice();
		for await (const policies of this.readPages<MergePolicy>(`${this.gitApiUrl}/policy/configurations`, query)) {
			for (const policy of policies) {
				if (policy.isEnabled === true && policy.isDeleted !== true && policy.isBlocking === true) {
					strategies = strategies.filter(strategy => allowsStrategy(policy, strategy));
				}
			}
		}
		return strategies;
	}

	private async readRef(ref: string): Promise<string | undefined> {
		const query = new URLSearchParams({ 'api-version': this.apiVersion, filter: ref.slice('refs/'.length) });
		for await (const refs of this.readPages<{ name: string; objectId: string }>(`${this.repoUrl}/refs`, query)) {
			const match = refs.find(row => row.name === ref);
			if (match != null) return isCommitSha(match.objectId) ? match.objectId : undefined;
		}
		return undefined;
	}

	private async *readPages<T>(url: string, query: URLSearchParams): AsyncGenerator<T[]> {
		const seen = new Set<string>();
		while (true) {
			const { body, headers } = await this.request<{ value?: T[] }>({
				url: `${url}?${query.toString()}`,
				headers: this.headers,
				redirect: 'error',
			});
			if (!Array.isArray(body?.value)) throw new AzurePullRequestWriteError('unknown');

			yield body.value;

			const next = headers['x-ms-continuationtoken'];
			if (!next) return;
			if (seen.has(next)) throw new AzurePullRequestWriteError('unknown');

			seen.add(next);
			query.set('continuationToken', next);
		}
	}

	private async readPullRequest(
		number: number,
	): Promise<{ raw: AzurePullRequest; pullRequest: AzureWrittenPullRequest }> {
		const { body: raw } = await this.request<AzurePullRequest>({
			url: this.pullRequestUrl(number),
			headers: this.headers,
			redirect: 'error',
		});
		const snapshot = this.toPullRequestSnapshot(raw, number);
		const { state } = snapshot;
		if (state === undefined) {
			const reported = getReportedMergeFailure(raw, this.errorRedactions);
			const failure = reported == null ? undefined : await this.withPolicyDetails(reported, number);
			throw new AzurePullRequestWriteError(failure?.reason ?? 'unknown', failure?.messages, failure?.policy);
		}
		return { raw: raw, pullRequest: { ...snapshot, state: state } };
	}

	private pullRequestUrl(number?: number): string {
		return `${this.repoUrl}/pullrequests${number === undefined ? '' : `/${number}`}?api-version=${this.apiVersion}`;
	}

	private toPullRequestSnapshot(raw: AzurePullRequest, number?: number): PullRequestSnapshot {
		if (
			!sameIdentifier(raw?.repository?.id, this.repository.repositoryId) ||
			!sameIdentifier(raw.repository.project?.id, this.repository.projectId) ||
			(number !== undefined && raw.pullRequestId !== number)
		) {
			throw new AzurePullRequestWriteError('not-found');
		}

		if (
			!isPositiveInt32(raw.pullRequestId) ||
			(raw.status !== 'active' && raw.status !== 'abandoned' && raw.status !== 'completed') ||
			typeof raw.title !== 'string' ||
			(raw.description != null && typeof raw.description !== 'string') ||
			!isBranchRef(raw.sourceRefName) ||
			!isBranchRef(raw.targetRefName)
		) {
			throw new AzurePullRequestWriteError('unknown');
		}

		const sourceSha = raw.lastMergeSourceCommit?.commitId;
		const targetSha = raw.lastMergeTargetCommit?.commitId;
		let state: PullRequestSnapshot['state'] = raw.status;
		if (state === 'completed' && raw.mergeStatus !== 'succeeded') {
			state = raw.mergeStatus === 'queued' ? 'active' : undefined;
		}
		return {
			repository: this.repository,
			number: raw.pullRequestId,
			url: getAzurePullRequestWebUrl(
				{
					pullRequestId: raw.pullRequestId,
					repository: {
						...raw.repository,
						name: this.repository.repositoryName,
						project: { id: this.repository.projectId, name: this.repository.projectName },
					},
				},
				this.baseUrl,
				this.repository.organization,
			),
			title: raw.title,
			description: raw.description ?? '',
			state: state,
			...((this.serverDrafts == null || this.serverDrafts.actions.length > 0) && {
				isDraft: typeof raw.isDraft === 'boolean' ? raw.isDraft : undefined,
				reviewerVotes: getReviewerVotes(raw),
			}),
			sourceRef: raw.sourceRefName,
			targetRef: raw.targetRefName,
			sourceSha: isCommitSha(sourceSha) ? sourceSha : undefined,
			targetSha: isCommitSha(targetSha) ? targetSha : undefined,
		};
	}

	private async save(options: WriteOptions, body: object): Promise<AzurePullRequestWriteResult> {
		if (!(await this.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

		const create = options.action === 'create';
		const number = create ? undefined : options.number;
		let raw: AzurePullRequest;
		try {
			({ body: raw } = await this.request<AzurePullRequest>({
				url: this.pullRequestUrl(number),
				method: create ? 'POST' : 'PATCH',
				headers: { ...this.headers, 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				redirect: 'error',
			}));
		} catch (ex) {
			const failure = toAzurePullRequestWriteFailure(
				ex,
				{ complete: options.action === 'complete' },
				this.errorRedactions,
			);
			return options.action === 'complete' ? this.withPolicyDetails(failure, options.number) : failure;
		}

		let snapshot: PullRequestSnapshot;
		try {
			snapshot = this.toPullRequestSnapshot(raw, number);
			if (
				options.action === 'publish' ||
				options.action === 'convert-to-draft' ||
				(options.action === 'create' && options.draft !== undefined)
			) {
				const latest = await this.readPullRequest(snapshot.number);
				if (!(await this.isSessionCurrent())) return { ok: false, reason: 'outcome-unknown' };

				snapshot = latest.pullRequest;
			}
		} catch {
			return { ok: false, reason: 'outcome-unknown' };
		}

		const receipt = this.getReceipt(options, raw, snapshot);
		return options.action === 'complete' && !receipt.ok ? this.withPolicyDetails(receipt, options.number) : receipt;
	}

	private async withPolicyDetails(
		failure: AzurePullRequestWriteFailure,
		number: number,
	): Promise<AzurePullRequestWriteFailure> {
		if (failure.reason !== 'policy-blocked' || failure.policy != null) return failure;

		const query = new URLSearchParams({
			'api-version': this.repository.server == null ? '7.1-preview.1' : '5.0-preview.1',
			artifactId: `vstfs:///CodeReview/CodeReviewId/${this.repository.projectId}/${number}`,
		});
		const url = `${this.collectionUrl}/${this.repository.projectId}/_apis/policy/evaluations`;
		try {
			for await (const evaluations of this.readPages<{
				status?: string;
				configuration?: {
					isEnabled?: boolean;
					isDeleted?: boolean;
					isBlocking?: boolean;
					type?: { id?: string };
				};
			}>(url, query)) {
				if (
					evaluations.some(
						evaluation =>
							(evaluation?.status === 'rejected' ||
								evaluation?.status === 'queued' ||
								evaluation?.status === 'running') &&
							evaluation.configuration?.isEnabled === true &&
							evaluation.configuration.isDeleted !== true &&
							evaluation.configuration.isBlocking === true &&
							sameIdentifier(evaluation.configuration.type?.id, 'fd2167ab-b0be-447a-8ec8-39368250530e'),
					)
				) {
					return { ...failure, policy: 'required-reviewers' };
				}
			}
		} catch {
			Logger.debug('Unable to read Azure pull request policy evaluations');
		}
		return failure;
	}

	private getReceipt(
		options: WriteOptions,
		raw: AzurePullRequest,
		snapshot: PullRequestSnapshot,
	): AzurePullRequestWriteResult {
		const { state, sourceRef, targetRef } = snapshot;
		let status: WriteStatus | undefined;
		switch (options.action) {
			case 'create':
				if (
					(this.repository.server == null || options.draft !== undefined) &&
					snapshot.isDraft !== (options.draft ?? false)
				) {
					break;
				}
				if (options.draft !== undefined && snapshot.reviewerVotes == null) break;

				if (state === 'active' && sourceRef === options.sourceRef && targetRef === options.targetRef) {
					status = 'created';
				}
				break;
			case 'publish':
			case 'convert-to-draft':
				if (
					state === 'active' &&
					snapshot.isDraft === (options.action === 'convert-to-draft') &&
					snapshot.reviewerVotes != null &&
					sameVotes(snapshot.reviewerVotes, options.action === 'publish' ? options.expectedReviewerVotes : [])
				) {
					status = 'updated';
				}
				break;
			case 'edit':
				if (
					(options.title === undefined || snapshot.title === options.title) &&
					(options.description === undefined || snapshot.description === options.description)
				) {
					status = 'updated';
				}
				break;
			case 'abandon':
				if (state === 'abandoned') {
					status = 'abandoned';
				}
				break;
			case 'reactivate':
				if (state === 'active') {
					status = 'reactivated';
				}
				break;
			case 'complete': {
				if (sourceRef !== options.expectedSourceRef || targetRef !== options.expectedTargetRef) break;

				const failure = getReportedMergeFailure(raw, this.errorRedactions);
				if (failure != null) return failure;

				if (state === 'active' && raw.mergeStatus === 'queued') {
					status = 'pending';
				} else if (state === 'completed') {
					status = 'completed';
				}
				break;
			}
		}

		return status === undefined || state === undefined
			? { ok: false, reason: 'outcome-unknown' }
			: { ok: true, status: status, pullRequest: { ...snapshot, state: state } };
	}
}
