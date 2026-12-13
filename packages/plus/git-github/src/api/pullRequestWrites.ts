import { GraphqlResponseError } from '@octokit/graphql';
import { AuthenticationError, AuthenticationErrorReason, RequestNotFoundError } from '@gitlens/git/errors.js';
import type { PullRequestMergeMethod, PullRequestMergeQueueActionResult } from '@gitlens/git/models/pullRequest.js';
import { handleEnterpriseDraftFieldError } from '../enterpriseDraftFieldError.js';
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
				  ))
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
		| 'base-changed'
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
};

export type PullRequestCreateCapabilityResult =
	| {
			ok: true;
			repositoryId: string;
			canCreate: boolean | undefined;
			/** Whether the repository's plan allows drafts; `false` on an installation without draft support. */
			draft: boolean | undefined;
	  }
	| PullRequestWriteFailure;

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
				requestReviews?: boolean;
				merge: MergeCapability;
			};
	  }
	| PullRequestWriteFailure;

export type PullRequestWriteResult =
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
				| 'queued';
			pullRequest: PullRequestWriteSnapshot;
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
	isDraft: boolean;
	repository: RepositoryIdentity;
};

type WriteNode = PullRequestNode & {
	__typename: 'PullRequest';
	viewerCanUpdate: boolean;
	viewerCanClose: boolean;
	viewerCanReopen: boolean;
	viewerDidAuthor?: boolean;
	isInMergeQueue?: boolean;
	isMergeQueueEnabled?: boolean;
	stack?: { id: string } | null;
	baseRef: { id: string } | null;
};

type DraftPlan = { planFeatures?: { draftPullRequests: boolean } | null };

type MergeRepository = RepositoryNode &
	DraftPlan & {
		mergeCommitAllowed: boolean;
		squashMergeAllowed: boolean;
		rebaseMergeAllowed: boolean;
		viewerDefaultMergeMethod?: string;
	};

type ResolvedPullRequest = { ok: true; node: WriteNode; repository: MergeRepository };

const repositoryIdentity = 'id owner { login } name';
export const repositoryFields = `${repositoryIdentity} isArchived isDisabled isLocked viewerPermission`;
export const pullRequestFields = `
	id number url title body state closedAt mergedAt updatedAt headRefOid baseRefName isDraft
	repository { ${repositoryIdentity} }
`;
const draftPlanFields = 'planFeatures { draftPullRequests }';
const planPaths = ['repository.planFeatures', 'repository.planFeatures.draftPullRequests'];
const draftPaths = [...planPaths, 'node.viewerDidAuthor', 'node.isInMergeQueue'];
const mergeMethods: readonly MergeMethod[] = ['merge', 'squash', 'rebase'];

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

function isTitle(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isValidWrite(input: GitHubPullRequestWrite): boolean {
	if (input.action === 'create') {
		return (
			isValidRepository(input) &&
			isTitle(input.title) &&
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
				(input.title === undefined || isTitle(input.title)) &&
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
				typeof input.expectedHeadSha === 'string' &&
				/^[a-f\d]{40}$/i.test(input.expectedHeadSha)
			);
		default:
			return false;
	}
}

export function pullRequestWriteFailure(
	ex: unknown,
	phase?: 'write' | 'draft' | 'merge' | 'enqueue',
): PullRequestWriteFailure {
	if (ex instanceof RequestNotFoundError) return { ok: false, reason: 'not-found' };
	if (ex instanceof AuthenticationError) {
		if (ex.reason === AuthenticationErrorReason.Forbidden) return { ok: false, reason: 'forbidden' };
		return { ok: false, reason: 'no-connection' };
	}

	const failure = issueWriteFailure(ex);
	if (failure.reason === 'rate-limit') return failure;

	if (phase === 'draft') {
		const error = ex instanceof GraphqlResponseError ? ex.errors?.[0] : undefined;
		if (error?.type === 'UNPROCESSABLE') return { ok: false, reason: 'blocked' };
	}

	if (phase === 'merge' || phase === 'enqueue') {
		const error = ex instanceof GraphqlResponseError ? ex.errors?.[0] : undefined;
		if (error?.type === 'UNPROCESSABLE') {
			if (/\b(?:expected head oid|head sha) does not match\b/i.test(error.message)) {
				return { ok: false, reason: 'head-changed' };
			}

			return { ok: false, reason: 'blocked' };
		}
	}

	return phase != null && failure.reason === 'unknown' ? { ok: false, reason: 'outcome-unknown' } : failure;
}

function hasWritePermission(repository: RepositoryNode): boolean | undefined {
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
	const closedAt = node.state === 'MERGED' ? (node.mergedAt ?? node.closedAt) : node.closedAt;
	return {
		owner: node.repository.owner.login,
		repo: node.repository.name,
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
	};
}

async function resolveNode(
	input: GitHubPullRequestWriteTarget,
	graphql: GraphqlRequest,
	origin?: string,
	draftSchema?: PullRequestDraftSchema,
): Promise<ResolvedPullRequest | PullRequestWriteFailure> {
	const { owner, repo, expectedNodeId } = input;
	const result = await graphql<{ repository: MergeRepository | null; node: WriteNode | null }>(
		`query PullRequestWriteTarget($owner: String!, $repo: String!, $expectedNodeId: ID!) {
			repository(owner: $owner, name: $repo, followRenames: false) {
				${repositoryFields}
				mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
				${origin == null ? `viewerDefaultMergeMethod ${draftPlanFields}` : draftSchema?.planFeatures ? draftPlanFields : ''}
			}
			node(id: $expectedNodeId) {
				__typename
				... on PullRequest {
					${pullRequestFields}
					viewerCanUpdate viewerCanClose viewerCanReopen
					baseRef { id }
					${
						origin == null
							? 'viewerDidAuthor isInMergeQueue isMergeQueueEnabled stack { id }'
							: `${draftSchema?.viewerDidAuthor ? 'viewerDidAuthor' : ''} ${draftSchema?.isInMergeQueue ? 'isInMergeQueue' : ''}`
					}
				}
			}
		}`,
		{ owner: owner, repo: repo, expectedNodeId: expectedNodeId },
	);
	const repository = result?.repository;
	const node = result?.node;
	if (repository == null || !isCanonicalPullRequest(input, repository, node, origin)) {
		return { ok: false, reason: 'not-found' };
	}

	return { ok: true, node: node, repository: repository };
}

export function isCanonicalPullRequest<N extends PullRequestNode>(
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

export async function resolveGitHubPullRequestWriteTarget(
	input: GitHubPullRequestWriteTarget,
	graphql: GraphqlRequest,
	enterprise?: EnterprisePullRequestWriteOptions,
): Promise<PullRequestWriteTargetResult> {
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	try {
		const schema = await readDraftSchema(enterprise);
		if (!schema.ok && isConnectionFailure(schema)) return schema;

		let draftSchema = schema.ok ? schema.schema : undefined;
		let resolved: ResolvedPullRequest | PullRequestWriteFailure;
		try {
			resolved = await resolveNode(input, graphql, enterprise?.origin, draftSchema);
		} catch (ex) {
			if (enterprise == null || draftSchema == null) throw ex;

			handleEnterpriseDraftFieldError(ex, draftPaths);
			draftSchema = undefined;
			resolved = await resolveNode(input, graphql, enterprise.origin);
		}
		if (!resolved.ok) return resolved;

		const { node, repository } = resolved;
		const writable = isRepositoryWritable(repository);
		return {
			ok: true,
			pullRequest: toSnapshot(node, enterprise?.origin),
			capabilities: {
				edit: writable && node.viewerCanUpdate,
				close: writable && node.state === 'OPEN' && node.viewerCanClose,
				reopen: writable && node.state === 'CLOSED' && node.viewerCanReopen,
				...getDraftCapabilities(resolved, draftSchema),
				requestReviews:
					enterprise == null
						? canRequestReviews(repository, node)
						: draftSchema?.reviewRequests === true &&
							enterprise.canRequestReviews != null &&
							canRequestReviews(repository, node) === true &&
							(await enterprise.canRequestReviews(input).catch(() => false)),
				merge: await getMergeCapability(resolved, graphql, enterprise),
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
	enterprise?: EnterprisePullRequestWriteOptions;
	isSessionCurrent: () => Promise<boolean>;
	enqueue: (nodeId: string, headSha: string) => Promise<PullRequestMergeQueueActionResult>;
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
} as const;

async function sendMutation(
	transport: WriteTransport,
	status: keyof typeof mutations,
	repository: RepositoryIdentity,
	values: Record<string, string | boolean | undefined>,
	previous?: PullRequestNode,
	expectedDraft?: boolean,
): Promise<PullRequestWriteResult> {
	if (!(await transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

	const [mutation, inputType] = mutations[status];
	const fields =
		status === 'created' && transport.enterprise?.origin != null
			? `${pullRequestFields} headRefName`
			: pullRequestFields;
	const pullRequest = `pullRequest { ${fields} }`;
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

		return pullRequestWriteFailure(
			error,
			status === 'merged'
				? 'merge'
				: status === 'queued'
					? 'enqueue'
					: status === 'marked-ready' || status === 'converted-to-draft'
						? 'draft'
						: 'write',
		);
	}

	const expectedState =
		status === 'created' ||
		status === 'reopened' ||
		status === 'queued' ||
		status === 'marked-ready' ||
		status === 'converted-to-draft'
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
		(node.state !== 'OPEN' && node.state !== 'CLOSED' && node.state !== 'MERGED')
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

	try {
		if (input.action === 'create') return await createPullRequest(input, transport);
		if (input.action === 'set-draft') return await setDraft(input, transport);

		const resolved = await resolveNode(input, transport.graphql, transport.enterprise?.origin);
		if (!resolved.ok) return resolved;

		const { node, repository } = resolved;
		if (!isRepositoryWritable(repository)) return { ok: false, reason: 'blocked' };
		if (input.action === 'merge' || input.action === 'enqueue') {
			return await mergePullRequest(input, resolved, transport);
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
