import { GraphqlResponseError } from '@octokit/graphql';
import { AuthenticationError, AuthenticationErrorReason, RequestNotFoundError } from '@gitlens/git/errors.js';
import type { PullRequestMergeMethod, PullRequestMergeQueueActionResult } from '@gitlens/git/models/pullRequest.js';
import { handleEnterpriseDraftFieldError } from '../enterpriseDraftFieldError.js';
import type { GitHubMergeQueueEntryState } from '../models.js';
import type { PullRequestDraftSchema } from './enterprisePullRequestDraftSchema.js';
import { gitHubDraftSchema } from './enterprisePullRequestDraftSchema.js';
import type {
	BranchPolicy,
	BranchRule,
	EnterprisePullRequestWriteOptions,
	GraphqlRequest,
} from './enterprisePullRequestMergePolicy.js';
import { readEnterprisePullRequestMergePolicy } from './enterprisePullRequestMergePolicy.js';
import { isGitHubWriteUrlOnInstallation, issueWriteFailure } from './issueWrites.js';

type MergeMethod = `${PullRequestMergeMethod}`;
export type GitHubPullRequestCreateTarget = { owner: string; repo: string };

export type GitHubPullRequestWriteTarget = GitHubPullRequestCreateTarget & { number: number; expectedNodeId: string };
export type GitHubPullRequestWriteTargetQuery = GitHubPullRequestWriteTarget &
	({ intent?: never } | { intent: 'dequeue'; expectedLogin: string });
export type GitHubPullRequestWrite =
	| (GitHubPullRequestCreateTarget & {
			action: 'create';
			title: string;
			body?: string;
			headRef: string;
			baseRef: string;
			expectedRepositoryId?: string;
			/** Omitted or `false` opens it ready for review. */
			draft?: boolean;
	  })
	| (GitHubPullRequestWriteTarget &
			(
				| { action: 'edit'; title?: string; body?: string }
				| { action: 'set-state'; state: 'open' | 'closed' }
				/** `false` marks a draft ready for review; `true` converts it back to a draft. */
				| { action: 'set-draft'; draft: boolean }
				| ({ expectedHeadSha: string; expectedBaseRef: string } & (
						| { action: 'merge'; mergeMethod: MergeMethod }
						| { action: 'enqueue' }
						| {
								action: 'dequeue';
								expectedLogin: string;
								expectedRepositoryId: string;
								expectedEntryId: string;
						  }
						/** Schedules a merge once GitHub's requirements are met; `mergeMethod` is required for a direct merge and must be omitted when the base requires a merge queue. */
						| { action: 'enable-auto-merge'; mergeMethod?: MergeMethod }
						/** Cancels the scheduled merge; `expectedMergeMethod` pins the request the caller showed. */
						| { action: 'disable-auto-merge'; expectedMergeMethod: MergeMethod }
				  ))
				/** Points the pull request at another branch of its own repository; `expectedBaseRef` is the base it had when read. */
				| { action: 'retarget'; baseRef: string; expectedBaseRef: string }
				/** Asks GitHub to merge the base branch into the head branch; `expectedBaseSha` pins the base tip the caller showed. */
				| {
						action: 'update-branch';
						expectedHeadSha: string;
						expectedBaseRef: string;
						expectedBaseSha?: string;
				  }
			));

export type PullRequestWriteFailure = {
	ok: false;
	reason:
		| 'unsupported'
		| 'no-connection'
		| 'forbidden'
		| 'not-found'
		| 'invalid-input'
		| 'rate-limit'
		| 'blocked'
		| 'head-changed'
		| 'not-queued'
		| 'entry-changed'
		| 'already-enabled'
		| 'not-enabled'
		| 'mergeable'
		| 'base-changed'
		| 'base-not-found'
		| 'conflict'
		| 'up-to-date'
		| 'unknown'
		| 'outcome-unknown';
};

export type PullRequestWriteSnapshot = {
	/** The installation origin for GitHub Enterprise Server pull requests. */
	domain?: string;
	owner: string;
	repo: string;
	number: number;
	nodeId: string;
	url: string;
	title: string;
	body: string;
	state: 'open' | 'closed' | 'merged';
	draft: boolean;
	closedAt?: string;
	updatedAt?: string;
	headSha: string;
	baseRef: string;
	/** The head branch, its repository and the base tip; absent on reads that do not select them, and `headRepository` also when the fork was deleted. */
	repositoryId: string;
	headRef?: string;
	headRepository?: { id: string; owner: string; repo: string };
	baseSha?: string;
	/** The scheduled merge GitHub reports; absent when none is scheduled or the read did not select it. */
	autoMerge?: PullRequestAutoMerge;
};

/** A scheduled merge: the method GitHub will apply (set by the queue where the base requires one) and who enabled it. */
export type PullRequestAutoMerge = { method: MergeMethod; enabledAt?: string; enabledBy?: string };

/** Whether a merge can be scheduled: `enabled` reports the current request, `available` how it would merge. */
export type PullRequestAutoMergeCapability =
	| (PullRequestAutoMerge & { kind: 'enabled'; canDisable: boolean })
	| { kind: 'available'; via: 'direct'; methods: MergeMethod[]; defaultMethod?: MergeMethod }
	| { kind: 'available'; via: 'queue' }
	| { kind: 'unavailable'; reason: PullRequestWriteFailure['reason'] };

/** What a branch update would merge into the head; `behindBy` counts the base commits the head lacks. */
export type PullRequestBranchUpdateCapability =
	| { kind: 'available'; behindBy: number; baseSha: string }
	| { kind: 'unavailable'; reason: PullRequestWriteFailure['reason'] };

/** Evidence of a branch update: the head before it and the base tip it merges; `mergeCommitSha` once confirmed. */
export type PullRequestBranchUpdate = { previousHeadSha: string; baseSha: string; mergeCommitSha?: string };

export type PullRequestCreateCapabilityResult =
	| {
			ok: true;
			repositoryId: string;
			canCreate: boolean | undefined;
			/** Whether the repository's plan allows drafts; `false` on an installation without draft support. */
			draft: boolean | undefined;
	  }
	| PullRequestWriteFailure;

type QueueEntry = { id: string; state: GitHubMergeQueueEntryState; position: number };
type DequeueCapability =
	| (QueueEntry & { kind: 'queued'; canDequeue: boolean })
	| { kind: 'not-queued' }
	| { kind: 'unavailable'; reason: PullRequestWriteFailure['reason'] };

type MergeCapability =
	| { kind: 'direct'; methods: MergeMethod[]; defaultMethod?: MergeMethod }
	| { kind: 'queue' }
	| { kind: 'unavailable'; reason: PullRequestWriteFailure['reason'] };

export type PullRequestWriteTargetResult =
	| {
			ok: true;
			pullRequest: PullRequestWriteSnapshot;
			capabilities: {
				edit: boolean;
				close: boolean;
				reopen: boolean;
				/** Mark the draft ready for review. */
				markReady: boolean;
				/** Convert the open pull request back to a draft. */
				convertToDraft: boolean;
				/** Request, remove and re-request reviews; `undefined` only for an open pull request in a writable GitHub.com repository whose viewer permission is unknown. */
				requestReviews?: boolean;
				merge: MergeCapability;
				dequeue?: DequeueCapability;
				/** Change the base to another branch of the same repository; GitHub.com only. */
				retarget: boolean;
				/** Merge the base into the head; GitHub.com only. */
				updateBranch: PullRequestBranchUpdateCapability;
				/** Schedule or cancel a merge once GitHub's requirements are met; GitHub.com only. */
				autoMerge: PullRequestAutoMergeCapability;
			};
	  }
	| PullRequestWriteFailure;

export type PullRequestWriteResult =
	| {
			ok: true;
			status: 'dequeued';
			dequeuedEntryId: string;
			pullRequest: PullRequestWriteSnapshot;
			credentialChanged?: true;
			branchUpdate?: never;
	  }
	| {
			ok: true;
			status:
				| 'created'
				| 'updated'
				| 'closed'
				| 'reopened'
				| 'marked-ready'
				| 'converted-to-draft'
				| 'merged'
				| 'queued'
				| 'retargeted'
				/** GitHub accepted the branch update and the read back saw the merge commit on the head. */
				| 'head-updated'
				/** GitHub accepted the branch update but the head had not moved when Core stopped reading. */
				| 'head-update-accepted'
				/** GitHub reports the scheduled merge in the receipt; the snapshot's `autoMerge` carries it. */
				| 'auto-merge-enabled'
				/** GitHub reports no scheduled merge in the receipt. */
				| 'auto-merge-disabled';
			pullRequest: PullRequestWriteSnapshot;
			branchUpdate?: PullRequestBranchUpdate;
			/** The result is confirmed, but its snapshot belongs to a replaced or disconnected credential. */
			credentialChanged?: true;
	  }
	| PullRequestWriteFailure;

export type RepositoryIdentity = {
	id: string;
	owner: { login: string };
	name: string;
};

export type RepositoryNode = RepositoryIdentity & {
	isArchived: boolean;
	isDisabled: boolean;
	isLocked: boolean;
	viewerPermission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'MODERATE' | 'TRIAGE' | 'READ' | null;
};

export type PullRequestNode = {
	id: string;
	number: number;
	url: string;
	title: string;
	body: string;
	state: 'OPEN' | 'CLOSED' | 'MERGED';
	closedAt: string | null;
	mergedAt: string | null;
	updatedAt: string;
	headRefOid: string;
	headRefName?: string;
	baseRefName: string;
	baseRef?: { target?: { oid: string } | null } | null;
	isDraft: boolean;
	repository: RepositoryIdentity;
	headRepository?: (RepositoryIdentity & { viewerPermission?: RepositoryNode['viewerPermission'] }) | null;
	autoMergeRequest?: AutoMergeRequestNode | null;
};

type AutoMergeRequestNode = {
	mergeMethod: string;
	enabledAt?: string | null;
	enabledBy?: { login: string } | null;
};

type WriteNode = PullRequestNode & {
	__typename: 'PullRequest';
	viewerCanUpdate: boolean;
	viewerCanClose: boolean;
	viewerCanReopen: boolean;
	viewerDidAuthor?: boolean;
	isInMergeQueue?: boolean;
	mergeQueueEntry?: QueueEntry | null;
	isMergeQueueEnabled?: boolean;
	maintainerCanModify?: boolean;
	stack?: { id: string } | null;
	baseRef: { id: string } | null;
	viewerCanEnableAutoMerge?: boolean;
	viewerCanDisableAutoMerge?: boolean;
	mergeStateStatus?: string;
};

type DraftPlan = { planFeatures?: { draftPullRequests: boolean } | null };

type MergeRepository = RepositoryNode &
	DraftPlan & {
		mergeCommitAllowed: boolean;
		squashMergeAllowed: boolean;
		rebaseMergeAllowed: boolean;
		viewerDefaultMergeMethod?: string;
		autoMergeAllowed?: boolean;
	};

type ResolvedPullRequest = { ok: true; node: WriteNode; repository: MergeRepository };

const repositoryIdentity = 'id owner { login } name';
export const repositoryFields = `${repositoryIdentity} isArchived isDisabled isLocked viewerPermission`;
export const pullRequestFields = `id number url title body state closedAt mergedAt updatedAt headRefOid headRefName baseRefName isDraft baseRef{target{oid}} repository{${repositoryIdentity}} headRepository{${repositoryIdentity}}`;
const draftPlanFields = 'planFeatures { draftPullRequests }';
const autoMergeFields = 'autoMergeRequest { mergeMethod enabledAt enabledBy { login } }';
const planPaths = ['repository.planFeatures', 'repository.planFeatures.draftPullRequests'];
const draftPaths = [...planPaths, 'node.viewerDidAuthor', 'node.isInMergeQueue'];
const mergeMethods: readonly MergeMethod[] = ['merge', 'squash', 'rebase'];
// SEE: observed on GitHub.com 2026-12-31; enablePullRequestAutoMerge refuses a pull request "in clean status" or "in unstable status"
const mergeableNowStates = ['CLEAN', 'UNSTABLE'];

function isValidRepository({ owner, repo }: GitHubPullRequestCreateTarget): boolean {
	return (
		typeof owner === 'string' &&
		/^[a-z\d_-]+$/i.test(owner) &&
		typeof repo === 'string' &&
		/^[a-z\d._-]+$/i.test(repo) &&
		repo !== '.' &&
		repo !== '..'
	);
}

export function isValidTarget(input: GitHubPullRequestWriteTarget): boolean {
	return (
		isValidRepository(input) &&
		Number.isInteger(input.number) &&
		input.number >= 1 &&
		input.number <= 2147483647 &&
		typeof input.expectedNodeId === 'string' &&
		input.expectedNodeId.trim().length > 0
	);
}

function isBranchName(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.trim() === value &&
		!value.includes(':') &&
		!value.startsWith('refs/') &&
		!value.startsWith('-')
	);
}

function isNonBlank(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isValidWrite(input: GitHubPullRequestWrite): boolean {
	if (input.action === 'create') {
		return (
			isValidRepository(input) &&
			isNonBlank(input.title) &&
			(input.draft === undefined || typeof input.draft === 'boolean') &&
			(input.body === undefined || typeof input.body === 'string') &&
			(input.expectedRepositoryId === undefined ||
				(typeof input.expectedRepositoryId === 'string' && input.expectedRepositoryId.trim().length > 0)) &&
			isBranchName(input.headRef) &&
			isBranchName(input.baseRef) &&
			input.headRef !== input.baseRef
		);
	}

	if (!isValidTarget(input)) return false;

	switch (input.action) {
		case 'edit':
			return (
				(input.title !== undefined || input.body !== undefined) &&
				(input.title === undefined || isNonBlank(input.title)) &&
				(input.body === undefined || typeof input.body === 'string')
			);
		case 'set-state':
			return input.state === 'open' || input.state === 'closed';
		case 'set-draft':
			return typeof input.draft === 'boolean';
		case 'merge':
		case 'enqueue':
			return (
				(input.action === 'enqueue' || mergeMethods.includes(input.mergeMethod)) &&
				isBranchName(input.expectedBaseRef) &&
				isSha(input.expectedHeadSha)
			);
		case 'dequeue':
			return (
				isNonBlank(input.expectedLogin) &&
				isNonBlank(input.expectedRepositoryId) &&
				isNonBlank(input.expectedEntryId) &&
				isBranchName(input.expectedBaseRef) &&
				isSha(input.expectedHeadSha)
			);
		case 'retarget':
			return (
				isBranchName(input.baseRef) &&
				isBranchName(input.expectedBaseRef) &&
				input.baseRef !== input.expectedBaseRef
			);
		case 'update-branch':
			return (
				isBranchName(input.expectedBaseRef) &&
				isSha(input.expectedHeadSha) &&
				(input.expectedBaseSha === undefined || isSha(input.expectedBaseSha))
			);
		case 'enable-auto-merge':
			return (
				(input.mergeMethod === undefined || mergeMethods.includes(input.mergeMethod)) &&
				isBranchName(input.expectedBaseRef) &&
				isSha(input.expectedHeadSha)
			);
		case 'disable-auto-merge':
			return (
				mergeMethods.includes(input.expectedMergeMethod) &&
				isBranchName(input.expectedBaseRef) &&
				isSha(input.expectedHeadSha)
			);
		default:
			return false;
	}
}

function isSha(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f\d]{40}$/i.test(value);
}

function sameSha(a: string, b: string | undefined): boolean {
	return a.toLowerCase() === b?.toLowerCase();
}

export function pullRequestWriteFailure(
	ex: unknown,
	phase?: 'write' | 'dequeue' | 'draft' | 'merge' | 'enqueue' | 'retarget' | 'update-branch' | 'auto-merge',
): PullRequestWriteFailure {
	if (ex instanceof RequestNotFoundError) return { ok: false, reason: 'not-found' };
	if (ex instanceof AuthenticationError) {
		if (ex.reason === AuthenticationErrorReason.Forbidden) return { ok: false, reason: 'forbidden' };
		return { ok: false, reason: 'no-connection' };
	}

	const failure = issueWriteFailure(ex);
	if (failure.reason === 'rate-limit') return failure;

	if (phase === 'draft' || phase === 'dequeue') {
		const error = ex instanceof GraphqlResponseError ? ex.errors?.[0] : undefined;
		if (error?.type === 'UNPROCESSABLE') return { ok: false, reason: 'blocked' };
	}

	if (phase === 'merge' || phase === 'enqueue' || phase === 'update-branch' || phase === 'auto-merge') {
		const error = ex instanceof GraphqlResponseError ? ex.errors?.[0] : undefined;
		if (error?.type === 'UNPROCESSABLE') {
			if (/\b(?:expected head oid|head sha) (?:does not|didn.t) match\b/i.test(error.message)) {
				return { ok: false, reason: 'head-changed' };
			}

			if (phase === 'update-branch') {
				if (/\bmerge conflict\b/i.test(error.message)) return { ok: false, reason: 'conflict' };
				if (/\bno new commits\b/i.test(error.message)) return { ok: false, reason: 'up-to-date' };
			}

			if (phase === 'auto-merge') {
				if (/\bauto.?merge is not allowed\b/i.test(error.message)) return { ok: false, reason: 'unsupported' };
				if (/\bin (?:clean|unstable) status\b/i.test(error.message)) return { ok: false, reason: 'mergeable' };
			}

			return { ok: false, reason: 'blocked' };
		}
	}

	if (phase === 'retarget') {
		const error = ex instanceof GraphqlResponseError ? ex.errors?.[0] : undefined;
		if (error?.type === 'UNPROCESSABLE') {
			return { ok: false, reason: /\bwas not found\b/i.test(error.message) ? 'base-not-found' : 'invalid-input' };
		}
	}

	return phase != null && failure.reason === 'unknown' ? { ok: false, reason: 'outcome-unknown' } : failure;
}

export function hasWritePermission(repository: Pick<RepositoryNode, 'viewerPermission'>): boolean | undefined {
	const { viewerPermission } = repository;
	return viewerPermission == null
		? undefined
		: viewerPermission === 'ADMIN' || viewerPermission === 'MAINTAIN' || viewerPermission === 'WRITE';
}

export function isRepositoryWritable(repository: RepositoryNode): boolean {
	return !repository.isArchived && !repository.isDisabled && !repository.isLocked;
}

// SEE: https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization
export function canRequestReviews(
	repository: RepositoryNode,
	node: Pick<PullRequestNode, 'state'>,
): boolean | undefined {
	if (!isRepositoryWritable(repository) || node.state !== 'OPEN' || repository.viewerPermission === 'READ') {
		return false;
	}

	return repository.viewerPermission == null ? undefined : true;
}

// SEE: https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization
function canChangeDraft({ node, repository }: Omit<ResolvedPullRequest, 'ok'>): boolean | undefined {
	if (!node.viewerCanUpdate) return false;
	if (node.viewerDidAuthor === true) return true;

	const canWrite = hasWritePermission(repository);
	return canWrite === false && typeof node.viewerDidAuthor !== 'boolean' ? undefined : canWrite;
}

function getDraftChangeRefusal(
	resolved: Omit<ResolvedPullRequest, 'ok'>,
	draft: boolean,
	schema: PullRequestDraftSchema,
): PullRequestWriteFailure['reason'] | undefined {
	const { node, repository } = resolved;
	if (!isRepositoryWritable(repository) || node.state !== 'OPEN' || node.isDraft === draft) return 'blocked';
	if (!(draft ? schema.convertToDraft && schema.planFeatures : schema.markReady)) return 'unsupported';
	if (draft) {
		if (repository.planFeatures?.draftPullRequests !== true) return 'unsupported';
		if (node.isInMergeQueue) return 'blocked';
	}

	const allowed = canChangeDraft(resolved);
	if (allowed === false) return 'forbidden';
	if (allowed !== true || (draft && !schema.isInMergeQueue && schema.mergeQueue)) return 'unknown';

	return undefined;
}

function getDraftCapabilities(
	resolved: Omit<ResolvedPullRequest, 'ok'>,
	schema: PullRequestDraftSchema | undefined,
): { markReady: boolean; convertToDraft: boolean } {
	return {
		markReady: schema != null && getDraftChangeRefusal(resolved, false, schema) == null,
		convertToDraft: schema != null && getDraftChangeRefusal(resolved, true, schema) == null,
	};
}

async function readDraftSchema(
	enterprise: EnterprisePullRequestWriteOptions | undefined,
): Promise<{ ok: true; schema: PullRequestDraftSchema } | PullRequestWriteFailure> {
	if (enterprise == null) return { ok: true, schema: gitHubDraftSchema };

	try {
		const schema = await enterprise.readDraftSchema();
		return schema == null ? { ok: false, reason: 'unknown' } : { ok: true, schema: schema };
	} catch (ex) {
		const failure = pullRequestWriteFailure(ex);
		return failure.reason === 'invalid-input' || failure.reason === 'not-found'
			? { ok: false, reason: 'unknown' }
			: failure;
	}
}

function isConnectionFailure(failure: PullRequestWriteFailure): boolean {
	return failure.reason === 'rate-limit' || failure.reason === 'no-connection';
}

function sameRepository(a: GitHubPullRequestCreateTarget, b: RepositoryIdentity): boolean {
	return a.owner.toLowerCase() === b.owner.login.toLowerCase() && a.repo.toLowerCase() === b.name.toLowerCase();
}

export function toSnapshot(node: PullRequestNode, origin?: string): PullRequestWriteSnapshot {
	const autoMerge = autoMergeOf(node);
	const closedAt = node.state === 'MERGED' ? (node.mergedAt ?? node.closedAt) : node.closedAt;
	return {
		owner: node.repository.owner.login,
		repo: node.repository.name,
		repositoryId: node.repository.id,
		number: node.number,
		nodeId: node.id,
		url: node.url,
		...(origin != null && { domain: origin }),
		title: node.title,
		body: node.body,
		state: node.state === 'OPEN' ? 'open' : node.state === 'CLOSED' ? 'closed' : 'merged',
		draft: node.isDraft,
		...(node.state !== 'OPEN' && typeof closedAt === 'string' ? { closedAt: closedAt } : {}),
		...(typeof node.updatedAt === 'string' ? { updatedAt: node.updatedAt } : {}),
		headSha: node.headRefOid,
		baseRef: node.baseRefName,
		...(typeof node.headRefName === 'string' ? { headRef: node.headRefName } : {}),
		...(node.headRepository != null
			? {
					headRepository: {
						id: node.headRepository.id,
						owner: node.headRepository.owner.login,
						repo: node.headRepository.name,
					},
				}
			: {}),
		...(typeof node.baseRef?.target?.oid === 'string' ? { baseSha: node.baseRef.target.oid } : {}),
		...(autoMerge != null ? { autoMerge: autoMerge } : {}),
	};
}

function autoMergeOf(node: Pick<PullRequestNode, 'autoMergeRequest'>): PullRequestAutoMerge | undefined {
	const request = node.autoMergeRequest;
	if (request == null) return undefined;

	const method = mergeMethods.find(allowed => allowed === request.mergeMethod?.toLowerCase());
	if (method == null) return undefined;

	return {
		method: method,
		...(typeof request.enabledAt === 'string' ? { enabledAt: request.enabledAt } : {}),
		...(typeof request.enabledBy?.login === 'string' ? { enabledBy: request.enabledBy.login } : {}),
	};
}

function getAutoMergeCapability(
	{ node, repository }: Omit<ResolvedPullRequest, 'ok'>,
	merge: MergeCapability,
): PullRequestAutoMergeCapability {
	const current = autoMergeOf(node);
	if (current != null) {
		return {
			kind: 'enabled',
			...current,
			canDisable:
				isRepositoryWritable(repository) && node.state === 'OPEN' && node.viewerCanDisableAutoMerge === true,
		};
	}

	if (node.autoMergeRequest === undefined || typeof node.viewerCanEnableAutoMerge !== 'boolean') {
		return { kind: 'unavailable', reason: 'unknown' };
	}
	if (merge.kind === 'unavailable') return merge;
	if (!node.viewerCanEnableAutoMerge) {
		if (merge.kind === 'direct' && repository.autoMergeAllowed === false) {
			return { kind: 'unavailable', reason: 'unsupported' };
		}

		return {
			kind: 'unavailable',
			reason:
				node.mergeStateStatus != null && mergeableNowStates.includes(node.mergeStateStatus)
					? 'mergeable'
					: 'unknown',
		};
	}
	if (merge.kind === 'queue') return { kind: 'available', via: 'queue' };
	if (repository.autoMergeAllowed !== true) return { kind: 'unavailable', reason: 'unsupported' };

	return { kind: 'available', via: 'direct', methods: merge.methods, defaultMethod: merge.defaultMethod };
}

async function resolveNode(
	input: GitHubPullRequestWriteTarget,
	graphql: GraphqlRequest,
	origin?: string,
	draftSchema?: PullRequestDraftSchema,
	dequeue = false,
): Promise<ResolvedPullRequest | PullRequestWriteFailure> {
	const { owner, repo, expectedNodeId } = input;
	const result = await graphql<{ repository: MergeRepository | null; node: WriteNode | null }>(
		`query PullRequestWriteTarget($owner: String!, $repo: String!, $expectedNodeId: ID!) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				${repositoryFields}
				mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
				${origin == null ? `viewerDefaultMergeMethod autoMergeAllowed ${draftPlanFields}` : draftSchema?.planFeatures ? draftPlanFields : ''}
			}
			node(id: $expectedNodeId) {
				__typename
				... on PullRequest {
					${pullRequestFields}
					viewerCanUpdate viewerCanClose viewerCanReopen
					baseRef { id }
					${dequeue ? 'mergeQueueEntry { id state position }' : ''}
					${
						origin == null
							? `viewerDidAuthor isInMergeQueue isMergeQueueEnabled stack { id } maintainerCanModify headRepository { viewerPermission } ${autoMergeFields} viewerCanEnableAutoMerge viewerCanDisableAutoMerge mergeStateStatus`
							: `${draftSchema?.viewerDidAuthor ? 'viewerDidAuthor' : ''} ${draftSchema?.isInMergeQueue ? 'isInMergeQueue' : ''}`
					}
				}
			}
		}`,
		{ owner: owner, repo: repo, expectedNodeId: expectedNodeId },
	);
	const repository = result?.repository;
	const node = result?.node;
	if (
		repository == null ||
		!isCanonicalPullRequest(input, repository, node, dequeue ? 'https://github.com' : origin)
	) {
		return { ok: false, reason: 'not-found' };
	}

	return { ok: true, node: node, repository: repository };
}

export function isCanonicalPullRequest<N extends Pick<PullRequestNode, 'number' | 'repository' | 'url'>>(
	input: GitHubPullRequestWriteTarget,
	repository: RepositoryIdentity,
	node: (N & { __typename: string }) | null | undefined,
	origin?: string,
): node is N & { __typename: 'PullRequest' } {
	return (
		sameRepository(input, repository) &&
		node?.__typename === 'PullRequest' &&
		node.number === input.number &&
		node.repository.id === repository.id &&
		sameRepository(input, node.repository) &&
		isGitHubWriteUrlOnInstallation(node.url, origin)
	);
}

async function readBranchRules(refId: string, graphql: GraphqlRequest): Promise<BranchPolicy | undefined> {
	type Response = {
		node: {
			id: string;
			refUpdateRule: { requiresLinearHistory: boolean } | null;
			rules: {
				nodes: (BranchRule | null)[] | null;
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
			};
		} | null;
	};
	const rules: BranchRule[] = [];
	const seen = new Set<string>();
	let requiresLinearHistory = false;
	let cursor: string | undefined;
	for (;;) {
		const response = await graphql<Response>(
			`
				query PullRequestBranchRules($id: ID!, $cursor: String) {
					node(id: $id) {
						... on Ref {
							id
							refUpdateRule {
								requiresLinearHistory
							}
							rules(first: 100, after: $cursor) {
								nodes {
									type
									parameters {
										... on PullRequestParameters {
											allowedMergeMethods
										}
									}
								}
								pageInfo {
									hasNextPage
									endCursor
								}
							}
						}
					}
				}
			`,
			{ id: refId, cursor: cursor },
		);
		const ref = response?.node;
		const page = ref?.rules;
		if (ref?.id !== refId || page?.nodes == null) return undefined;

		requiresLinearHistory ||= ref.refUpdateRule?.requiresLinearHistory === true;

		for (const rule of page.nodes) {
			if (rule == null) return undefined;

			rules.push(rule);
		}

		if (!page.pageInfo.hasNextPage) return { rules: rules, requiresLinearHistory: requiresLinearHistory };

		const nextCursor = page.pageInfo.endCursor;
		if (nextCursor == null || seen.has(nextCursor)) return undefined;

		seen.add(nextCursor);
		cursor = nextCursor;
	}
}

async function getMergeCapability(
	resolved: ResolvedPullRequest,
	graphql: GraphqlRequest,
	enterprise?: EnterprisePullRequestWriteOptions,
): Promise<MergeCapability> {
	const { node, repository } = resolved;
	if (
		!isRepositoryWritable(repository) ||
		node.state !== 'OPEN' ||
		node.isDraft ||
		node.isInMergeQueue ||
		node.baseRef == null
	) {
		return { kind: 'unavailable', reason: 'blocked' };
	}

	const canWrite = hasWritePermission(repository);
	if (canWrite !== true) return { kind: 'unavailable', reason: canWrite === false ? 'forbidden' : 'unknown' };
	if (node.stack != null) return { kind: 'unavailable', reason: 'unsupported' };
	if (node.isMergeQueueEnabled) return { kind: 'queue' };

	try {
		if (enterprise != null) {
			const policy = await readEnterprisePullRequestMergePolicy(
				{ id: node.id, baseRef: node.baseRefName, baseRefId: node.baseRef.id },
				{ owner: repository.owner.login, repo: repository.name },
				graphql,
				enterprise.readBranchRules,
			);
			return 'kind' in policy ? policy : getDirectMergeCapability(repository, policy);
		}

		const policy = await readBranchRules(node.baseRef.id, graphql);
		if (policy == null) return { kind: 'unavailable', reason: 'unknown' };
		if (policy.rules.some(rule => rule.type === 'MERGE_QUEUE')) return { kind: 'queue' };

		return getDirectMergeCapability(repository, policy);
	} catch (ex) {
		return { kind: 'unavailable', reason: pullRequestWriteFailure(ex).reason };
	}
}

function getDirectMergeCapability(
	repository: MergeRepository,
	{ rules, requiresLinearHistory }: BranchPolicy,
): MergeCapability {
	const linearHistory = requiresLinearHistory || rules.some(rule => rule.type === 'REQUIRED_LINEAR_HISTORY');
	const methods = mergeMethods.filter(method => {
		const allowed =
			method === 'merge'
				? repository.mergeCommitAllowed && !linearHistory
				: method === 'squash'
					? repository.squashMergeAllowed
					: repository.rebaseMergeAllowed;
		return (
			allowed &&
			rules.every(rule => {
				const permitted = rule.type === 'PULL_REQUEST' ? rule.parameters?.allowedMergeMethods : undefined;
				return permitted == null || permitted.some(allowedMethod => allowedMethod.toLowerCase() === method);
			})
		);
	});
	if (methods.length === 0) return { kind: 'unavailable', reason: 'blocked' };

	const preference = repository.viewerDefaultMergeMethod?.toLowerCase();
	const defaultMethod = methods.find(method => method === preference);
	return { kind: 'direct', methods: methods, defaultMethod: defaultMethod };
}

function getDequeueCapability({ node, repository }: ResolvedPullRequest): DequeueCapability {
	const entry = node.mergeQueueEntry;
	if (node.state !== 'OPEN' || node.isDraft || node.baseRef == null) {
		return { kind: 'unavailable', reason: 'blocked' };
	}

	if (entry === null && node.isInMergeQueue === false) return { kind: 'not-queued' };
	if (
		node.isInMergeQueue !== true ||
		entry == null ||
		!isNonBlank(entry.id) ||
		!isNonBlank(entry.state) ||
		!Number.isInteger(entry.position) ||
		entry.position < 1
	) {
		return { kind: 'unavailable', reason: 'unknown' };
	}

	return {
		kind: 'queued',
		id: entry.id,
		state: entry.state,
		position: entry.position,
		canDequeue: isRepositoryWritable(repository) && hasWritePermission(repository) === true,
	};
}

export async function resolveGitHubPullRequestWriteTarget(
	input: GitHubPullRequestWriteTargetQuery,
	graphql: GraphqlRequest,
	enterprise?: EnterprisePullRequestWriteOptions,
): Promise<PullRequestWriteTargetResult> {
	const dequeue = input.intent === 'dequeue';
	if (!isValidTarget(input) || (dequeue && !isNonBlank(input.expectedLogin))) {
		return { ok: false, reason: 'invalid-input' };
	}

	if (dequeue && enterprise != null) return { ok: false, reason: 'unsupported' };

	try {
		const schema = await readDraftSchema(enterprise);
		if (!schema.ok && isConnectionFailure(schema)) return schema;

		let draftSchema = schema.ok ? schema.schema : undefined;
		let resolved: ResolvedPullRequest | PullRequestWriteFailure;
		try {
			resolved = await resolveNode(input, graphql, enterprise?.origin, draftSchema, dequeue);
		} catch (ex) {
			if (enterprise == null || draftSchema == null) throw ex;

			handleEnterpriseDraftFieldError(ex, draftPaths);
			draftSchema = undefined;
			resolved = await resolveNode(input, graphql, enterprise.origin);
		}
		if (!resolved.ok) return resolved;

		const { node, repository } = resolved;
		const writable = isRepositoryWritable(repository);
		const merge = await getMergeCapability(resolved, graphql, enterprise);
		return {
			ok: true,
			pullRequest: toSnapshot(node, enterprise?.origin),
			capabilities: {
				edit: writable && node.viewerCanUpdate,
				close: writable && node.state === 'OPEN' && node.viewerCanClose,
				reopen: writable && node.state === 'CLOSED' && node.viewerCanReopen,
				...getDraftCapabilities(resolved, draftSchema),
				requestReviews: enterprise == null ? canRequestReviews(repository, node) : false,
				merge: merge,
				...(dequeue && { dequeue: getDequeueCapability(resolved) }),
				retarget: enterprise == null && getRetargetRefusal(resolved) == null,
				updateBranch:
					enterprise == null
						? await getBranchUpdateCapability(resolved, graphql)
						: { kind: 'unavailable', reason: 'unsupported' },
				autoMerge:
					enterprise == null
						? getAutoMergeCapability(resolved, merge)
						: { kind: 'unavailable', reason: 'unsupported' },
			},
		};
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

export async function getGitHubPullRequestCreateCapability(
	input: GitHubPullRequestCreateTarget,
	graphql: GraphqlRequest,
	enterprise?: EnterprisePullRequestWriteOptions,
): Promise<PullRequestCreateCapabilityResult> {
	if (!isValidRepository(input)) return { ok: false, reason: 'invalid-input' };

	try {
		const schema = await readDraftSchema(enterprise);
		if (!schema.ok && isConnectionFailure(schema)) return schema;

		const draftSchema = schema.ok ? schema.schema : undefined;
		const drafts = draftSchema?.create === true && draftSchema.planFeatures;
		const readRepository = (includePlan: boolean) =>
			graphql<{ repository: (RepositoryNode & DraftPlan) | null }>(
				`query PullRequestCreateCapability($owner: String!, $repo: String!) {
				repository(owner: $owner, name: $repo, followRenames: false) {
					${repositoryFields} ${includePlan ? draftPlanFields : ''}
				}
			}`,
				{ owner: input.owner, repo: input.repo },
			);
		let planUnavailable = false;
		const result = await readRepository(drafts).catch((ex: unknown) => {
			if (!drafts || enterprise == null) throw ex;

			handleEnterpriseDraftFieldError(ex, planPaths);
			planUnavailable = true;
			return readRepository(false);
		});
		const repository = result?.repository;
		if (repository == null || !sameRepository(input, repository)) return { ok: false, reason: 'not-found' };

		return {
			ok: true,
			repositoryId: repository.id,
			canCreate: isRepositoryWritable(repository) && (repository.viewerPermission == null ? undefined : true),
			draft:
				planUnavailable || draftSchema == null
					? undefined
					: drafts
						? repository.planFeatures?.draftPullRequests
						: false,
		};
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}

type WriteTransport = {
	graphql: GraphqlRequest;
	readBack: GraphqlRequest;
	enterprise?: EnterprisePullRequestWriteOptions;
	isSessionCurrent: () => Promise<boolean>;
	enqueue: (nodeId: string, headSha: string) => Promise<PullRequestMergeQueueActionResult>;
	dequeue: (nodeId: string) => Promise<string | undefined>;
};

const mutations = {
	created: ['createPullRequest', 'CreatePullRequestInput'],
	updated: ['updatePullRequest', 'UpdatePullRequestInput'],
	closed: ['closePullRequest', 'ClosePullRequestInput'],
	reopened: ['reopenPullRequest', 'ReopenPullRequestInput'],
	'marked-ready': ['markPullRequestReadyForReview', 'MarkPullRequestReadyForReviewInput'],
	'converted-to-draft': ['convertPullRequestToDraft', 'ConvertPullRequestToDraftInput'],
	merged: ['mergePullRequest', 'MergePullRequestInput'],
	queued: ['enqueuePullRequest', 'EnqueuePullRequestInput'],
	retargeted: ['updatePullRequest', 'UpdatePullRequestInput'],
	'head-update-accepted': ['updatePullRequestBranch', 'UpdatePullRequestBranchInput'],
	'auto-merge-enabled': ['enablePullRequestAutoMerge', 'EnablePullRequestAutoMergeInput'],
	'auto-merge-disabled': ['disablePullRequestAutoMerge', 'DisablePullRequestAutoMergeInput'],
} as const;

const phases: Partial<Record<keyof typeof mutations, Parameters<typeof pullRequestWriteFailure>[1]>> = {
	merged: 'merge',
	queued: 'enqueue',
	'marked-ready': 'draft',
	'converted-to-draft': 'draft',
	retargeted: 'retarget',
	'head-update-accepted': 'update-branch',
	'auto-merge-enabled': 'auto-merge',
	'auto-merge-disabled': 'auto-merge',
};

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function sendMutation(
	transport: WriteTransport,
	status: keyof typeof mutations,
	repository: RepositoryIdentity,
	values: Record<string, string | boolean | undefined>,
	previous?: PullRequestNode,
	expectedDraft?: boolean,
): Promise<Exclude<PullRequestWriteResult, { status: 'dequeued' }>> {
	if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

	const [mutation, inputType] = mutations[status];
	const autoMerge = status === 'auto-merge-enabled' || status === 'auto-merge-disabled';
	const pullRequest = `pullRequest { ${pullRequestFields}${autoMerge ? ` ${autoMergeFields}` : ''} }`;
	const selection = status === 'queued' ? `mergeQueueEntry { id ${pullRequest} }` : pullRequest;
	type Payload = {
		change: {
			pullRequest?: PullRequestNode | null;
			mergeQueueEntry?: { id: string; pullRequest: PullRequestNode | null } | null;
		} | null;
	};
	let payload: Payload | undefined;
	let error: unknown;
	try {
		payload = await transport.graphql<Payload>(
			`mutation WritePullRequest($input: ${inputType}!) {
				change: ${mutation}(input: $input) { ${selection} }
			}`,
			{ input: values },
		);
	} catch (ex) {
		error = ex;
		if (ex instanceof GraphqlResponseError) {
			payload = ex.data as Payload | undefined;
		}
	}

	const entry = payload?.change?.mergeQueueEntry;
	const node =
		status === 'queued'
			? typeof entry?.id === 'string' && entry.id
				? entry.pullRequest
				: undefined
			: payload?.change?.pullRequest;
	if (node == null && error != null) {
		if (
			error instanceof GraphqlResponseError &&
			error.errors?.some(item => item.path?.[0] === 'change' && item.path.length > 1)
		) {
			return { ok: false, reason: 'outcome-unknown' };
		}

		return pullRequestWriteFailure(error, phases[status] ?? 'write');
	}

	const expectedState =
		status === 'created' ||
		status === 'reopened' ||
		status === 'queued' ||
		status === 'marked-ready' ||
		status === 'converted-to-draft' ||
		status === 'retargeted' ||
		status === 'head-update-accepted' ||
		autoMerge
			? 'OPEN'
			: status === 'closed'
				? 'CLOSED'
				: status === 'merged'
					? 'MERGED'
					: undefined;
	if (
		node?.repository?.id !== repository.id ||
		(previous != null && (node.id !== previous.id || node.number !== previous.number)) ||
		(expectedState != null && node.state !== expectedState) ||
		(expectedDraft != null && node.isDraft !== expectedDraft) ||
		typeof node.isDraft !== 'boolean' ||
		typeof node.repository.owner?.login !== 'string' ||
		typeof node.repository.name !== 'string' ||
		typeof node.id !== 'string' ||
		!Number.isInteger(node.number) ||
		typeof node.url !== 'string' ||
		typeof node.title !== 'string' ||
		typeof node.body !== 'string' ||
		typeof node.headRefOid !== 'string' ||
		typeof node.baseRefName !== 'string' ||
		!isGitHubWriteUrlOnInstallation(node.url, transport.enterprise?.origin) ||
		(node.state !== 'OPEN' && node.state !== 'CLOSED' && node.state !== 'MERGED') ||
		(autoMerge && (autoMergeOf(node) != null) !== (status === 'auto-merge-enabled'))
	) {
		return { ok: false, reason: 'outcome-unknown' };
	}

	if (transport.enterprise?.origin != null) {
		if (
			status === 'created' &&
			(node.baseRefName !== values.baseRefName || node.headRefName !== values.headRefName)
		) {
			return { ok: false, reason: 'outcome-unknown' };
		}
		if (
			(status === 'merged' || status === 'queued') &&
			(node.baseRefName !== previous?.baseRefName ||
				node.headRefOid.toLowerCase() !== previous.headRefOid.toLowerCase())
		) {
			return { ok: false, reason: 'outcome-unknown' };
		}
	}

	return { ok: true, status: status, pullRequest: toSnapshot(node, transport.enterprise?.origin) };
}

async function createPullRequest(
	input: Extract<GitHubPullRequestWrite, { action: 'create' }>,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	type CreateRepository = RepositoryNode & DraftPlan & { base: { id: string } | null; head: { id: string } | null };
	const draft = input.draft === true;
	let drafts = false;
	if (draft) {
		const schema = await readDraftSchema(transport.enterprise);
		if (!schema.ok) return schema;

		drafts = schema.schema.create && schema.schema.planFeatures;
	}

	const result = await transport
		.graphql<{ repository: CreateRepository | null }>(
			`query PullRequestCreateTarget($owner: String!, $repo: String!, $base: String!, $head: String!) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				${repositoryFields} ${drafts ? draftPlanFields : ''}
				base: ref(qualifiedName: $base) { id }
				head: ref(qualifiedName: $head) { id }
			}
		}`,
			{
				owner: input.owner,
				repo: input.repo,
				base: `refs/heads/${input.baseRef}`,
				head: `refs/heads/${input.headRef}`,
			},
		)
		.catch((ex: unknown) => {
			if (!drafts || transport.enterprise == null) throw ex;

			handleEnterpriseDraftFieldError(ex, planPaths);
			return 'unknown' as const;
		});
	if (result === 'unknown') return { ok: false, reason: 'unknown' };

	const repository = result?.repository;
	if (
		repository == null ||
		!sameRepository(input, repository) ||
		(input.expectedRepositoryId != null && input.expectedRepositoryId !== repository.id)
	) {
		return { ok: false, reason: 'not-found' };
	}

	if (!isRepositoryWritable(repository)) return { ok: false, reason: 'blocked' };
	if (repository.base == null || repository.head == null) return { ok: false, reason: 'invalid-input' };
	if (draft && (!drafts || repository.planFeatures?.draftPullRequests !== true)) {
		return { ok: false, reason: 'unsupported' };
	}

	return sendMutation(
		transport,
		'created',
		repository,
		{
			repositoryId: repository.id,
			baseRefName: input.baseRef,
			headRefName: input.headRef,
			title: input.title,
			body: input.body,
			...(draft && { draft: true }),
		},
		undefined,
		draft || undefined,
	);
}

async function dequeuePullRequest(
	input: Extract<GitHubPullRequestWrite, { action: 'dequeue' }>,
	resolved: ResolvedPullRequest,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const { node, repository } = resolved;
	if (repository.id !== input.expectedRepositoryId || node.id !== input.expectedNodeId) {
		return { ok: false, reason: 'not-found' };
	}

	if (!sameSha(input.expectedHeadSha, node.headRefOid)) return { ok: false, reason: 'head-changed' };
	if (node.baseRefName !== input.expectedBaseRef) return { ok: false, reason: 'base-changed' };

	const entry = getDequeueCapability(resolved);
	if (entry.kind === 'unavailable') return { ok: false, reason: entry.reason };
	if (entry.kind === 'not-queued') return { ok: false, reason: 'not-queued' };
	if (entry.id !== input.expectedEntryId) return { ok: false, reason: 'entry-changed' };
	if (!entry.canDequeue) return { ok: false, reason: 'forbidden' };
	if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

	try {
		const id = await transport.dequeue(node.id);
		if (id !== entry.id) return { ok: false, reason: 'outcome-unknown' };

		return { ok: true, status: 'dequeued', dequeuedEntryId: id, pullRequest: toSnapshot(node) };
	} catch (ex) {
		if (ex instanceof GraphqlResponseError && ex.errors?.some(error => (error.path?.length ?? 0) > 1)) {
			return { ok: false, reason: 'outcome-unknown' };
		}

		return pullRequestWriteFailure(ex, 'dequeue');
	}
}

async function mergePullRequest(
	input: Extract<GitHubPullRequestWrite, { action: 'merge' | 'enqueue' }>,
	resolved: ResolvedPullRequest,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const { node, repository } = resolved;
	if (node.headRefOid.toLowerCase() !== input.expectedHeadSha.toLowerCase()) {
		return { ok: false, reason: 'head-changed' };
	}

	if (node.baseRefName !== input.expectedBaseRef) return { ok: false, reason: 'base-changed' };

	const capability = await getMergeCapability(resolved, transport.graphql, transport.enterprise);
	if (capability.kind === 'unavailable') return { ok: false, reason: capability.reason };

	if (
		input.action === 'merge'
			? capability.kind !== 'direct' || !capability.methods.includes(input.mergeMethod)
			: capability.kind !== 'queue'
	) {
		return { ok: false, reason: 'blocked' };
	}

	if (transport.enterprise?.origin != null) {
		const current = await resolveNode(
			{ ...input, expectedNodeId: node.id },
			transport.graphql,
			transport.enterprise.origin,
		);
		if (!current.ok) return current;
		if (current.node.id !== node.id || current.repository.id !== repository.id) {
			return { ok: false, reason: 'not-found' };
		}

		if (current.node.baseRefName !== input.expectedBaseRef || current.node.baseRef?.id !== node.baseRef?.id) {
			return { ok: false, reason: 'base-changed' };
		}
		if (current.node.headRefOid.toLowerCase() !== input.expectedHeadSha.toLowerCase()) {
			return { ok: false, reason: 'head-changed' };
		}
		if (current.node.state !== 'OPEN' || current.node.isDraft || !isRepositoryWritable(current.repository)) {
			return { ok: false, reason: 'blocked' };
		}
	}

	const values = { pullRequestId: node.id, expectedHeadOid: node.headRefOid };
	if (input.action === 'merge') {
		return sendMutation(
			transport,
			'merged',
			repository,
			{ ...values, mergeMethod: input.mergeMethod.toUpperCase() },
			node,
		);
	}

	if (transport.enterprise?.origin != null) return sendMutation(transport, 'queued', repository, values, node);

	if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

	try {
		const result = await transport.enqueue(node.id, node.headRefOid);
		if (result.status === 'queued' && result.entry != null) {
			return { ok: true, status: 'queued', pullRequest: toSnapshot(node) };
		}

		if (result.status !== 'failed') return { ok: false, reason: 'outcome-unknown' };

		switch (result.reason) {
			case 'permission':
				return { ok: false, reason: 'forbidden' };
			case 'already-queued':
			case 'not-allowed':
				return { ok: false, reason: 'blocked' };
			case 'head-changed':
			case 'unsupported':
				return { ok: false, reason: result.reason };
			default:
				return { ok: false, reason: 'outcome-unknown' };
		}
	} catch (ex) {
		return pullRequestWriteFailure(ex, 'enqueue');
	}
}

async function setAutoMerge(
	input: Extract<GitHubPullRequestWrite, { action: 'enable-auto-merge' | 'disable-auto-merge' }>,
	resolved: ResolvedPullRequest,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const { node, repository } = resolved;
	if (!sameSha(node.headRefOid, input.expectedHeadSha)) return { ok: false, reason: 'head-changed' };
	if (node.baseRefName !== input.expectedBaseRef) return { ok: false, reason: 'base-changed' };

	const current = autoMergeOf(node);
	if (input.action === 'disable-auto-merge') {
		if (current == null) {
			return { ok: false, reason: node.autoMergeRequest === undefined ? 'unknown' : 'not-enabled' };
		}
		if (current.method !== input.expectedMergeMethod) return { ok: false, reason: 'entry-changed' };
		if (node.state !== 'OPEN') return { ok: false, reason: 'blocked' };
		if (!isRepositoryWritable(repository) || node.viewerCanDisableAutoMerge !== true) {
			return { ok: false, reason: 'forbidden' };
		}

		// KEEP: disablePullRequestAutoMerge takes no expectedHeadOid, so the head and the request are only checked in this preflight
		return sendMutation(transport, 'auto-merge-disabled', repository, { pullRequestId: node.id }, node);
	}

	if (current != null) return { ok: false, reason: 'already-enabled' };

	const capability = getAutoMergeCapability(resolved, await getMergeCapability(resolved, transport.graphql));
	if (capability.kind === 'enabled') return { ok: false, reason: 'already-enabled' };
	if (capability.kind === 'unavailable') return { ok: false, reason: capability.reason };

	const values = { pullRequestId: node.id, expectedHeadOid: node.headRefOid };
	if (capability.via === 'queue') {
		if (input.mergeMethod != null) return { ok: false, reason: 'invalid-input' };

		return sendMutation(transport, 'auto-merge-enabled', repository, values, node);
	}

	if (input.mergeMethod == null) return { ok: false, reason: 'invalid-input' };
	if (!capability.methods.includes(input.mergeMethod)) return { ok: false, reason: 'blocked' };

	const written = await sendMutation(
		transport,
		'auto-merge-enabled',
		repository,
		{ ...values, mergeMethod: input.mergeMethod.toUpperCase() },
		node,
	);
	return written.ok && written.pullRequest.autoMerge?.method !== input.mergeMethod
		? { ok: false, reason: 'outcome-unknown' }
		: written;
}

async function setDraft(
	input: Extract<GitHubPullRequestWrite, { action: 'set-draft' }>,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const result = await readDraftSchema(transport.enterprise);
	if (!result.ok) return result;

	const resolved = await resolveNode(input, transport.graphql, transport.enterprise?.origin, result.schema).catch(
		(ex: unknown) => {
			if (transport.enterprise == null) throw ex;

			handleEnterpriseDraftFieldError(ex, draftPaths);
			return { ok: false, reason: 'unknown' } as const;
		},
	);
	if (!resolved.ok) return resolved;

	const refusal = getDraftChangeRefusal(resolved, input.draft, result.schema);
	if (refusal != null) return { ok: false, reason: refusal };

	const { node, repository } = resolved;
	return sendMutation(
		transport,
		input.draft ? 'converted-to-draft' : 'marked-ready',
		repository,
		{ pullRequestId: node.id },
		node,
		input.draft,
	);
}

function getRetargetRefusal({
	node,
	repository,
}: Omit<ResolvedPullRequest, 'ok'>): PullRequestWriteFailure['reason'] | undefined {
	if (!isRepositoryWritable(repository) || node.state !== 'OPEN') return 'blocked';

	return node.viewerCanUpdate ? undefined : 'forbidden';
}

// SEE: https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request-branch — the write lands on the head repository,
// so a fork needs push access there or `maintainerCanModify` with write access to the base repository
function canUpdateHead({ node, repository }: Omit<ResolvedPullRequest, 'ok'>): boolean | undefined {
	const { headRepository } = node;
	if (headRepository == null) return false;
	if (headRepository.id === repository.id) return hasWritePermission(repository);

	const fork = hasWritePermission({ viewerPermission: headRepository.viewerPermission ?? null });
	if (fork === true) return true;
	if (node.maintainerCanModify) {
		const base = hasWritePermission(repository);
		if (base !== false) return base;
	}

	return fork;
}

async function getBranchUpdateCapability(
	resolved: Omit<ResolvedPullRequest, 'ok'>,
	graphql: GraphqlRequest,
): Promise<PullRequestBranchUpdateCapability> {
	const { node, repository } = resolved;
	if (
		!isRepositoryWritable(repository) ||
		node.state !== 'OPEN' ||
		node.isInMergeQueue ||
		node.headRepository == null
	) {
		return { kind: 'unavailable', reason: 'blocked' };
	}

	const allowed = canUpdateHead(resolved);
	if (allowed !== true) return { kind: 'unavailable', reason: allowed === false ? 'forbidden' : 'unknown' };
	if (typeof node.headRefName !== 'string') return { kind: 'unavailable', reason: 'unknown' };

	try {
		const result = await graphql<{
			node: {
				mergeable?: string;
				baseRef: { target: { oid: string } | null; compare: { behindBy: number } | null } | null;
			} | null;
		}>(
			`
				query PullRequestBranchUpdate($id: ID!, $headRef: String!) {
					node(id: $id) {
						... on PullRequest {
							mergeable
							baseRef {
								target {
									oid
								}
								compare(headRef: $headRef) {
									behindBy
								}
							}
						}
					}
				}
			`,
			// SEE: observed on GitHub.com 2026-12-31; the GraphQL reference documents `Ref.compare(headRef)` without the `owner:branch` form a fork needs
			{ id: node.id, headRef: `${node.headRepository.owner.login}:${node.headRefName}` },
		);
		const behindBy = result?.node?.baseRef?.compare?.behindBy;
		const baseSha = result?.node?.baseRef?.target?.oid;
		if (typeof behindBy !== 'number' || typeof baseSha !== 'string') {
			return { kind: 'unavailable', reason: 'unknown' };
		}
		if (result?.node?.mergeable === 'CONFLICTING') return { kind: 'unavailable', reason: 'conflict' };
		if (behindBy === 0) return { kind: 'unavailable', reason: 'up-to-date' };

		return { kind: 'available', behindBy: behindBy, baseSha: baseSha };
	} catch (ex) {
		return { kind: 'unavailable', reason: pullRequestWriteFailure(ex).reason };
	}
}

async function retargetPullRequest(
	input: Extract<GitHubPullRequestWrite, { action: 'retarget' }>,
	resolved: ResolvedPullRequest,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const { node, repository } = resolved;
	const refusal = getRetargetRefusal(resolved);
	if (refusal != null) return { ok: false, reason: refusal };
	if (node.baseRefName !== input.expectedBaseRef) return { ok: false, reason: 'base-changed' };
	if (node.headRepository?.id === repository.id && node.headRefName === input.baseRef) {
		return { ok: false, reason: 'invalid-input' };
	}

	const result = await transport.graphql<{ node: { __typename: string; ref?: { id: string } | null } | null }>(
		`query PullRequestBaseCandidate($id: ID!, $ref: String!) {
			node(id: $id) { __typename ... on Repository { ref(qualifiedName: $ref) { id } } }
		}`,
		{ id: repository.id, ref: `refs/heads/${input.baseRef}` },
	);
	if (result?.node?.__typename !== 'Repository') return { ok: false, reason: 'not-found' };
	if (result.node.ref == null) return { ok: false, reason: 'base-not-found' };

	const written = await sendMutation(
		transport,
		'retargeted',
		repository,
		{ pullRequestId: node.id, baseRefName: input.baseRef },
		node,
	);
	if (written.ok ? written.pullRequest.baseRef === input.baseRef : written.reason !== 'outcome-unknown') {
		return written;
	}

	// KEEP: GitHub has no precondition for the base, so a lost or stale reply is settled from the canonical pull request, never by sending again
	const current = await readPullRequest(transport, node.id);
	return current != null && current.baseRefName === input.baseRef
		? { ok: true, status: 'retargeted', pullRequest: toSnapshot(current) }
		: { ok: false, reason: 'outcome-unknown' };
}

// KEEP: undefined is a read lost in transit, worth another try; null is an answer that no longer names this pull request.
// The read never reports an unauthorized token: the write's outcome stays uncertain whatever the read's own failure
async function readPullRequest(transport: WriteTransport, id: string): Promise<HeadAfterUpdate | null | undefined> {
	const read = await transport
		.readBack<{ node: HeadAfterUpdate | null }>(
			`query AfterWrite($id:ID!){node(id:$id){__typename ...on PullRequest{${pullRequestFields} headRef{target{oid ...on Commit{parents(first:2){nodes{oid}}}}}}}}`,
			{ id: id },
		)
		.catch(() => undefined);
	if (read == null) return undefined;

	const current = read.node;
	return current?.__typename === 'PullRequest' && current.id === id && typeof current.headRefOid === 'string'
		? current
		: null;
}

type HeadAfterUpdate = PullRequestNode & {
	__typename: string;
	headRef: { target: { oid: string; parents?: { nodes: ({ oid: string } | null)[] | null } } | null } | null;
};

// KEEP: GitHub merges the base tip it sees at merge time, so a merge of the live tip read alongside the head is the requested update even when the base moved after the pin
function mergedBaseOf(current: HeadAfterUpdate, previousHeadSha: string, pinnedBaseSha: string): string | undefined {
	const target = current.headRef?.target;
	if (target == null || !sameSha(current.headRefOid, target.oid)) return undefined;

	const parents = target.parents?.nodes?.map(parent => parent?.oid) ?? [];
	if (parents.length !== 2 || !parents.some(parent => sameSha(previousHeadSha, parent))) return undefined;

	const other = parents.find(parent => !sameSha(previousHeadSha, parent));
	return other != null &&
		[pinnedBaseSha, current.baseRef?.target?.oid].some(sha => sha != null && sameSha(sha, other))
		? other
		: undefined;
}

async function updatePullRequestBranch(
	input: Extract<GitHubPullRequestWrite, { action: 'update-branch' }>,
	resolved: ResolvedPullRequest,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	const { node, repository } = resolved;
	if (!sameSha(node.headRefOid, input.expectedHeadSha)) return { ok: false, reason: 'head-changed' };
	if (node.baseRefName !== input.expectedBaseRef) return { ok: false, reason: 'base-changed' };

	const capability = await getBranchUpdateCapability(resolved, transport.graphql);
	if (capability.kind === 'unavailable') return { ok: false, reason: capability.reason };
	if (input.expectedBaseSha != null && !sameSha(input.expectedBaseSha, capability.baseSha)) {
		return { ok: false, reason: 'base-changed' };
	}

	const previousHeadSha = node.headRefOid;
	const accepted = await sendMutation(
		transport,
		'head-update-accepted',
		repository,
		{ pullRequestId: node.id, expectedHeadOid: previousHeadSha },
		node,
	);
	if (!accepted.ok && accepted.reason !== 'outcome-unknown') return accepted;

	const branchUpdate: PullRequestBranchUpdate = { previousHeadSha: previousHeadSha, baseSha: capability.baseSha };
	// KEEP: GitHub applies the merge after answering, so only a later read of the head proves it happened
	for (const delay of [1500, 2500, 3000]) {
		await wait(delay);
		const current = await readPullRequest(transport, node.id);
		if (current === undefined) continue;
		if (current === null) break;
		if (sameSha(current.headRefOid, previousHeadSha)) continue;

		const mergedBase = mergedBaseOf(current, previousHeadSha, capability.baseSha);
		if (!accepted.ok && mergedBase === undefined) break;

		return {
			ok: true,
			status: mergedBase === undefined ? 'head-update-accepted' : 'head-updated',
			pullRequest: toSnapshot(current),
			branchUpdate:
				mergedBase === undefined
					? branchUpdate
					: { ...branchUpdate, baseSha: mergedBase, mergeCommitSha: current.headRefOid },
		};
	}

	return accepted.ok ? { ...accepted, branchUpdate: branchUpdate } : accepted;
}

export async function writeGitHubPullRequest(
	input: GitHubPullRequestWrite,
	transport: WriteTransport,
): Promise<PullRequestWriteResult> {
	if (
		!isValidWrite(input) ||
		(transport.enterprise?.origin != null && input.action === 'create' && input.expectedRepositoryId == null)
	) {
		return { ok: false, reason: 'invalid-input' };
	}

	const branches = input.action === 'retarget' || input.action === 'update-branch';
	const autoMerge = input.action === 'enable-auto-merge' || input.action === 'disable-auto-merge';
	if ((branches || autoMerge || input.action === 'dequeue') && transport.enterprise?.origin != null) {
		return { ok: false, reason: 'unsupported' };
	}

	try {
		if (input.action === 'create') return await createPullRequest(input, transport);
		if (input.action === 'set-draft') return await setDraft(input, transport);

		const resolved = await resolveNode(
			input,
			transport.graphql,
			transport.enterprise?.origin,
			undefined,
			input.action === 'dequeue',
		);
		if (!resolved.ok) return resolved;

		const { node, repository } = resolved;
		if (!isRepositoryWritable(repository)) return { ok: false, reason: 'blocked' };
		if (input.action === 'dequeue') return await dequeuePullRequest(input, resolved, transport);
		if (input.action === 'merge' || input.action === 'enqueue') {
			return await mergePullRequest(input, resolved, transport);
		}

		if (input.action === 'retarget') return await retargetPullRequest(input, resolved, transport);
		if (input.action === 'update-branch') return await updatePullRequestBranch(input, resolved, transport);
		if (input.action === 'enable-auto-merge' || input.action === 'disable-auto-merge') {
			return await setAutoMerge(input, resolved, transport);
		}

		if (input.action === 'edit') {
			if (!node.viewerCanUpdate) return { ok: false, reason: 'forbidden' };

			return await sendMutation(
				transport,
				'updated',
				repository,
				{ pullRequestId: node.id, title: input.title, body: input.body },
				node,
			);
		}

		const close = input.state === 'closed';
		if (node.state !== (close ? 'OPEN' : 'CLOSED')) return { ok: false, reason: 'blocked' };
		if (close ? !node.viewerCanClose : !node.viewerCanReopen) return { ok: false, reason: 'forbidden' };

		return await sendMutation(
			transport,
			close ? 'closed' : 'reopened',
			repository,
			{ pullRequestId: node.id },
			node,
		);
	} catch (ex) {
		return pullRequestWriteFailure(ex);
	}
}
