import { uuid } from '@gitlens/utils/crypto.js';
import { getResponseHeader } from '../errors.js';
import type {
	BitbucketPullRequestCreateCapabilityOptions,
	BitbucketPullRequestCreateCapabilityResult,
	BitbucketPullRequestMergeCapability,
	BitbucketPullRequestMergeStatusOptions,
	BitbucketPullRequestMergeStatusResult,
	BitbucketPullRequestMergeStrategy,
	BitbucketPullRequestRepository,
	BitbucketPullRequestWriteFailure,
	BitbucketPullRequestWriteOptions,
	BitbucketPullRequestWriteReleaseOptions,
	BitbucketPullRequestWriteReleaseResult,
	BitbucketPullRequestWriteResult,
	BitbucketPullRequestWriteTargetResult,
	BitbucketUnsettledPullRequestWrite,
	BitbucketWrittenPullRequest,
} from '../models/bitbucketPullRequestWrites.js';
import {
	BitbucketPullRequestWriteError,
	getBitbucketMergeRefusal,
	toBitbucketPullRequestWriteFailure,
} from './bitbucketPullRequestWriteErrors.js';
import type { BitbucketPullRequestWriteLedger } from './bitbucketPullRequestWriteLedger.js';
import type { ProviderRequestFunction } from './models.js';
import { isCommitSha, isPositiveInt32, isWriteIdentifier, sameIdentifier } from './utils/writeInputs.js';

const apiUrl = 'https://api.bitbucket.org/2.0';
const webUrl = 'https://bitbucket.org';
const mergeStrategies: BitbucketPullRequestMergeStrategy[] = [
	'merge_commit',
	'squash',
	'fast_forward',
	'squash_fast_forward',
	'rebase_fast_forward',
	'rebase_merge',
];
// SEE: https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-merge-post
const queueStrategies: BitbucketPullRequestMergeStrategy[] = ['merge_commit', 'squash', 'rebase_merge'];
const uuidPattern = /^\{[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\}$/i;
const slugPattern = /^[\w.-]+$/;
const mergeTaskIdPattern = /^(?!\.{1,2}$)[\w.:-]{1,256}$/;

type FailureReason = BitbucketPullRequestWriteFailure['reason'];
type MergeOptions = Extract<BitbucketPullRequestWriteOptions, { action: 'merge' }>;
type CreateOptions = Extract<BitbucketPullRequestWriteOptions, { action: 'create' }>;
type SendContext = {
	createdNotBefore?: number;
	onReceipt?: (pullRequest: BitbucketWrittenPullRequest) => void;
};
type WriteStatus = Extract<BitbucketPullRequestWriteResult, { ok: true }>['status'];
type PendingResult = Extract<BitbucketPullRequestWriteResult, { status: 'pending' }>;
type SettledResult = Exclude<BitbucketPullRequestWriteResult, PendingResult>;
type SentResult = SettledResult | Omit<PendingResult, 'unsettled'>;

type RawRepository = {
	uuid?: unknown;
	slug?: unknown;
	full_name?: unknown;
	workspace?: { uuid?: unknown; slug?: unknown };
	mainbranch?: { name?: unknown } | null;
};

type RawEndpoint = {
	branch?: { name?: unknown };
	commit?: { hash?: unknown } | null;
	repository?: { uuid?: unknown } | null;
};

type RawPullRequest = {
	id?: unknown;
	title?: unknown;
	description?: unknown;
	state?: unknown;
	draft?: unknown;
	queued?: unknown;
	author?: { uuid?: unknown } | null;
	created_on?: unknown;
	updated_on?: unknown;
	source?: RawEndpoint;
	destination?: RawEndpoint;
};

type RawBranch = {
	name?: unknown;
	target?: { hash?: unknown };
	merge_strategies?: unknown;
	default_merge_strategy?: unknown;
};

type RawMergeTask = {
	task_status?: unknown;
	merge_result?: RawPullRequest;
	queued_pullrequest?: { type?: unknown; pullrequest?: RawPullRequest | null } | null;
};

type RawMergeabilityCheck = { type?: unknown; blocking?: unknown; required?: unknown };

type PullRequestRead = { pullRequest: BitbucketWrittenPullRequest; sourceHash: string | undefined };

type TargetBranch = { sha: string; strategies: BitbucketPullRequestMergeStrategy[]; defaultStrategy?: string };

function isBitbucketUuid(value: unknown): value is string {
	return typeof value === 'string' && uuidPattern.test(value);
}

function isSlugOrUuid(value: unknown): value is string {
	return isBitbucketUuid(value) || (typeof value === 'string' && slugPattern.test(value) && !/^\.\.?$/.test(value));
}

function isBranchName(name: unknown): name is string {
	return (
		typeof name === 'string' &&
		name.length > 0 &&
		!name.startsWith('refs/') &&
		!name.startsWith('-') &&
		![...name].some(character => character <= ' ' || '~^:?*[\\"\x7f'.includes(character)) &&
		!name.includes('..') &&
		!name.includes('@{') &&
		name !== '@' &&
		!name.endsWith('.') &&
		name.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
	);
}

function isTitle(title: unknown): title is string {
	return typeof title === 'string' && title.trim().length > 0;
}

function seg(value: string): string {
	return encodeURIComponent(value);
}

function isAttemptPullRequest(
	pullRequest: BitbucketWrittenPullRequest,
	sourceBranch: string,
	targetBranch: string | undefined,
): boolean {
	return (
		!pullRequest.isCrossRepository &&
		pullRequest.sourceBranch === sourceBranch &&
		(targetBranch === undefined || pullRequest.targetBranch === targetBranch)
	);
}

function getCreateKey(repositoryId: string, sourceBranch: string): string {
	return `create\n${repositoryId.toLowerCase()}\n${sourceBranch}`;
}

function getMergeKey(repositoryId: string, number: number): string {
	return `merge\n${repositoryId.toLowerCase()}\n${number}`;
}

function isBitbucketMergeTaskId(value: unknown): value is string {
	return typeof value === 'string' && mergeTaskIdPattern.test(value);
}

export function isBitbucketPullRequestMergeStatusRead(options: BitbucketPullRequestMergeStatusOptions): boolean {
	return (
		(options.providerId === undefined || options.providerId === 'bitbucket') &&
		isWriteIdentifier(options.connectionId) &&
		isBitbucketUuid(options.workspaceId) &&
		isBitbucketUuid(options.repositoryId) &&
		isBitbucketUuid(options.expectedAccountId) &&
		isPositiveInt32(options.number) &&
		isBitbucketMergeTaskId(options.mergeTaskId) &&
		isBranchName(options.expectedSourceBranch) &&
		isBranchName(options.expectedTargetBranch) &&
		options.expectedSourceBranch !== options.expectedTargetBranch &&
		isCommitSha(options.expectedSourceSha)
	);
}

export function isBitbucketPullRequestScope(options: BitbucketPullRequestCreateCapabilityOptions): boolean {
	return (
		(options.providerId === undefined || options.providerId === 'bitbucket') &&
		isWriteIdentifier(options.connectionId) &&
		isSlugOrUuid(options.workspace) &&
		isSlugOrUuid(options.repository) &&
		(options.expectedAccountId === undefined || isBitbucketUuid(options.expectedAccountId))
	);
}

export function isBitbucketPullRequestWrite(options: BitbucketPullRequestWriteOptions): boolean {
	if (
		(options.providerId !== undefined && options.providerId !== 'bitbucket') ||
		!isWriteIdentifier(options.connectionId) ||
		!isBitbucketUuid(options.workspaceId) ||
		!isBitbucketUuid(options.repositoryId) ||
		!isBitbucketUuid(options.expectedAccountId)
	) {
		return false;
	}

	if (options.action === 'create') {
		return (
			isBranchName(options.sourceBranch) &&
			isBranchName(options.targetBranch) &&
			options.sourceBranch !== options.targetBranch &&
			isTitle(options.title) &&
			(options.description === undefined || typeof options.description === 'string')
		);
	}

	if (!isPositiveInt32(options.number)) return false;

	switch (options.action) {
		case 'edit':
			return (
				(options.title !== undefined || options.description !== undefined) &&
				(options.title === undefined || isTitle(options.title)) &&
				(options.description === undefined || typeof options.description === 'string')
			);
		case 'decline':
			return true;
		case 'merge':
			return (
				mergeStrategies.includes(options.strategy) &&
				isBranchName(options.expectedSourceBranch) &&
				isBranchName(options.expectedTargetBranch) &&
				options.expectedSourceBranch !== options.expectedTargetBranch &&
				isCommitSha(options.expectedSourceSha) &&
				isCommitSha(options.expectedTargetSha)
			);
		default:
			return false;
	}
}

export function isBitbucketPullRequestWriteRelease(options: BitbucketPullRequestWriteReleaseOptions): boolean {
	return (
		(options.providerId === undefined || options.providerId === 'bitbucket') &&
		isWriteIdentifier(options.connectionId) &&
		isBitbucketUuid(options.workspaceId) &&
		isBitbucketUuid(options.repositoryId) &&
		isBitbucketUuid(options.expectedAccountId) &&
		isWriteIdentifier(options.attemptId) &&
		(options.action === 'create'
			? isBranchName(options.sourceBranch)
			: options.action === 'merge' &&
				isPositiveInt32(options.number) &&
				(options.mergeTaskId === undefined || isBitbucketMergeTaskId(options.mergeTaskId)))
	);
}

function toStrategies(value: unknown): BitbucketPullRequestMergeStrategy[] {
	return Array.isArray(value) ? mergeStrategies.filter(strategy => value.includes(strategy)) : [];
}

function getBlockingCheckFailure(checks: RawMergeabilityCheck[]): FailureReason | undefined {
	const blocking = new Set(checks.filter(check => check.blocking === true).map(check => check.type));
	if (blocking.size === 0) return undefined;
	if (blocking.has('pullrequest_state_check')) return 'conflict';
	if (blocking.has('current_user_permission_check')) return 'forbidden';
	if (blocking.has('git_mergeability_check')) return 'conflict';

	return 'policy-blocked';
}

function getMergeStateFailure(pullRequest: BitbucketWrittenPullRequest): FailureReason | undefined {
	if (pullRequest.state !== 'open' || pullRequest.queued) return 'conflict';
	if (pullRequest.isCrossRepository) return 'unsupported';
	if (pullRequest.draft) return 'policy-blocked';

	return undefined;
}

function getMergeRefFailure(options: MergeOptions, read: PullRequestRead): FailureReason | undefined {
	const { pullRequest, sourceHash } = read;
	if (pullRequest.sourceBranch !== options.expectedSourceBranch) return 'source-changed';
	if (pullRequest.targetBranch !== options.expectedTargetBranch) return 'target-changed';
	if (sourceHash == null || !options.expectedSourceSha.toLowerCase().startsWith(sourceHash)) return 'source-changed';

	return undefined;
}

export class BitbucketPullRequestWriter {
	static async connect(
		request: ProviderRequestFunction,
		accessToken: string,
		options: BitbucketPullRequestCreateCapabilityOptions,
		isSessionCurrent: () => Promise<boolean>,
		ledger: BitbucketPullRequestWriteLedger,
	): Promise<BitbucketPullRequestWriter> {
		const headers = { Authorization: `Bearer ${accessToken}` };
		const { body: user } = await request<{ uuid?: unknown }>({
			url: `${apiUrl}/user`,
			headers: headers,
			redirect: 'error',
		});
		const accountId = user?.uuid;
		if (
			!isBitbucketUuid(accountId) ||
			(options.expectedAccountId !== undefined && !sameIdentifier(accountId, options.expectedAccountId))
		) {
			throw new BitbucketPullRequestWriteError('no-connection');
		}

		const { body: repo } = await request<RawRepository>({
			url: `${apiUrl}/repositories/${seg(options.workspace)}/${seg(options.repository)}`,
			headers: headers,
			redirect: 'error',
		});
		const workspace = repo?.workspace;
		if (
			!isBitbucketUuid(repo?.uuid) ||
			!isBitbucketUuid(workspace?.uuid) ||
			!isSlugOrUuid(repo.slug) ||
			!isSlugOrUuid(workspace.slug) ||
			typeof repo.full_name !== 'string' ||
			!sameIdentifier(isBitbucketUuid(options.workspace) ? workspace.uuid : workspace.slug, options.workspace) ||
			!sameIdentifier(isBitbucketUuid(options.repository) ? repo.uuid : repo.slug, options.repository)
		) {
			throw new BitbucketPullRequestWriteError('not-found');
		}

		const mainBranch = repo.mainbranch?.name;
		return new BitbucketPullRequestWriter(
			request,
			headers,
			accountId,
			{
				workspaceId: workspace.uuid,
				workspaceSlug: workspace.slug,
				repositoryId: repo.uuid,
				repositorySlug: repo.slug,
				fullName: repo.full_name,
			},
			isBranchName(mainBranch) ? mainBranch : undefined,
			isSessionCurrent,
			ledger,
		);
	}

	private readonly repoUrl: string;

	private constructor(
		private readonly request: ProviderRequestFunction,
		private readonly headers: { Authorization: string },
		private readonly accountId: string,
		private readonly repository: BitbucketPullRequestRepository,
		private readonly defaultBranch: string | undefined,
		private readonly isSessionCurrent: () => Promise<boolean>,
		private readonly ledger: BitbucketPullRequestWriteLedger,
	) {
		this.repoUrl = `${apiUrl}/repositories/${seg(repository.workspaceId)}/${seg(repository.repositoryId)}`;
	}

	getCreateCapability(): BitbucketPullRequestCreateCapabilityResult {
		return {
			ok: true,
			accountId: this.accountId,
			repository: this.repository,
			...(this.defaultBranch !== undefined && { defaultBranch: this.defaultBranch }),
		};
	}

	async resolveTarget(number: number): Promise<BitbucketPullRequestWriteTargetResult> {
		if (!isPositiveInt32(number)) return { ok: false, reason: 'invalid-input' };

		const read = await this.readPullRequest(number);
		const open = read.pullRequest.state === 'open';
		const key = getMergeKey(this.repository.repositoryId, number);
		if (!open) {
			this.ledger.settle(key);
		}

		const target = await this.getMergeTarget(read);
		const { pullRequest } = target;
		const unsettled = open ? this.ledger.get(key) : undefined;
		let merge: BitbucketPullRequestMergeCapability = target.merge;
		if (unsettled != null) {
			merge =
				merge.kind === 'available'
					? { kind: 'unavailable', reason: 'outcome-unknown', unsettled: unsettled }
					: { ...merge, unsettled: unsettled };
		}
		return {
			ok: true,
			accountId: this.accountId,
			pullRequest: pullRequest,
			capabilities: { edit: open, decline: open, reopen: false, merge: merge },
		};
	}

	async write(options: BitbucketPullRequestWriteOptions): Promise<BitbucketPullRequestWriteResult> {
		if (options.action === 'create') {
			const key = getCreateKey(this.repository.repositoryId, options.sourceBranch);
			return this.ledger.run(key, () => this.create(options, key));
		}
		if (options.action === 'merge') {
			const key = getMergeKey(this.repository.repositoryId, options.number);
			return this.ledger.run(key, () => this.merge(options, key));
		}

		const current = await this.readPullRequest(options.number);
		switch (options.action) {
			case 'edit':
				if (current.pullRequest.state !== 'open') return { ok: false, reason: 'conflict' };

				return this.send(options, 'PUT', this.pullRequestUrl(options.number), {
					title: options.title,
					description: options.description,
				});
			case 'decline':
				if (current.pullRequest.state !== 'open') return { ok: false, reason: 'conflict' };

				return this.send(options, 'POST', `${this.pullRequestUrl(options.number)}/decline`);
		}
	}

	private async create(options: CreateOptions, key: string): Promise<BitbucketPullRequestWriteResult> {
		const [source, target] = await Promise.all([
			this.readBranch(options.sourceBranch),
			this.readBranch(options.targetBranch),
		]);
		if (source == null || target == null) return { ok: false, reason: 'not-found' };

		const preflight = await this.readCreateEvidence(key, options.sourceBranch);
		if (preflight.open.length) return { ok: false, reason: 'conflict' };
		if (preflight.unsettled != null) {
			return { ok: false, reason: 'outcome-unknown', unsettled: preflight.unsettled };
		}

		const { serverTime } = preflight;
		const dispatchedAt = Date.now();
		let pullRequestNumber: number | undefined;
		const result = await this.send(
			options,
			'POST',
			`${this.repoUrl}/pullrequests`,
			{
				title: options.title,
				description: options.description,
				source: { branch: { name: options.sourceBranch } },
				destination: { branch: { name: options.targetBranch } },
			},
			{
				createdNotBefore: serverTime,
				onReceipt: pullRequest => {
					if (!pullRequest.isCrossRepository && pullRequest.sourceBranch === options.sourceBranch) {
						pullRequestNumber = pullRequest.number;
					}
				},
			},
		);
		return this.recordUnsettled(key, result, {
			attemptId: uuid(),
			accountId: this.accountId,
			dispatchedAt: dispatchedAt,
			action: 'create',
			sourceBranch: options.sourceBranch,
			targetBranch: options.targetBranch,
			...(pullRequestNumber !== undefined && { pullRequestNumber: pullRequestNumber }),
		});
	}

	private async readCreateEvidence(
		key: string,
		branch: string,
	): Promise<{
		open: number[];
		serverTime: number | undefined;
		landed?: number;
		closed?: BitbucketWrittenPullRequest;
		unsettled?: BitbucketUnsettledPullRequestWrite;
	}> {
		const entry = this.ledger.get(key);
		const receipt = entry?.action === 'create' ? entry.pullRequestNumber : undefined;
		// KEEP: Bitbucket updates an open pull request from the same source branch instead of creating one.
		const open: number[] = [];
		const serverTime = await this.scanPullRequests(this.getOpenPullRequestsFromQuery(branch), pr => {
			if (!sameIdentifier(pr?.source?.repository?.uuid, this.repository.repositoryId)) return false;
			if (pr.state === 'MERGED' || pr.state === 'DECLINED' || pr.state === 'SUPERSEDED') return false;

			open.push(isPositiveInt32(pr.id) ? pr.id : Number.NaN);
			return receipt !== undefined ? pr.id === receipt : open.length > 1;
		});
		const landed = receipt !== undefined && open.includes(receipt) ? receipt : undefined;
		const closed = !open.length && receipt !== undefined ? await this.readClosed(receipt) : undefined;
		if (entry == null || landed !== undefined || closed != null) {
			this.ledger.settle(key);
			return { open: open, serverTime: serverTime, landed: landed, closed: closed };
		}

		return { open: open, serverTime: serverTime, unsettled: entry };
	}

	// KEEP: another account may lack pull request read access, so it learns nothing about the attempt.
	private refuseRelease(
		reason: 'conflict' | 'invalid-input',
		held: BitbucketUnsettledPullRequestWrite,
	): BitbucketPullRequestWriteReleaseResult {
		return sameIdentifier(held.accountId, this.accountId)
			? { ok: false, reason: reason, unsettled: held }
			: { ok: false, reason: reason };
	}

	private async readShownPullRequest(
		number: number | undefined,
		sourceBranch: string,
		targetBranch: string | undefined,
	): Promise<BitbucketWrittenPullRequest | undefined> {
		if (number === undefined) return undefined;

		// KEEP: the decision is made; a failed read of the pull request to show only leaves it out.
		const pullRequest = await this.readPullRequest(number).then(
			read => read.pullRequest,
			() => undefined,
		);
		return pullRequest?.state === 'open' && isAttemptPullRequest(pullRequest, sourceBranch, targetBranch)
			? pullRequest
			: undefined;
	}

	private async readClosed(number: number): Promise<BitbucketWrittenPullRequest | undefined> {
		const pullRequest = await this.readPullRequest(number).then(
			read => read.pullRequest,
			(ex: unknown) => {
				if (toBitbucketPullRequestWriteFailure(ex).reason === 'not-found') return undefined;

				throw ex;
			},
		);
		return pullRequest != null && pullRequest.state !== 'open' ? pullRequest : undefined;
	}

	private recordUnsettled(
		key: string,
		result: SentResult,
		write: BitbucketUnsettledPullRequestWrite,
	): BitbucketPullRequestWriteResult {
		if (result.ok ? result.status !== 'pending' : result.reason !== 'outcome-unknown') {
			return result as SettledResult;
		}

		this.ledger.record(key, write);
		const unsettled = this.ledger.get(key)!;
		return result.ok ? { ...result, status: 'pending', unsettled: unsettled } : { ...result, unsettled: unsettled };
	}

	private async merge(options: MergeOptions, key: string): Promise<BitbucketPullRequestWriteResult> {
		const current = await this.readPullRequest(options.number);
		const held = this.ledger.get(key);
		if (held != null) {
			if (current.pullRequest.state === 'open') return { ok: false, reason: 'outcome-unknown', unsettled: held };

			this.ledger.settle(key);
		}

		const failure = getMergeStateFailure(current.pullRequest) ?? getMergeRefFailure(options, current);
		if (failure != null) return { ok: false, reason: failure };

		const checks = await this.readMergeabilityChecks(options.number);
		const [latest, source, target] = await Promise.all([
			this.readPullRequest(options.number),
			this.readBranch(options.expectedSourceBranch),
			this.readBranch(options.expectedTargetBranch),
		]);
		const latestFailure = getMergeStateFailure(latest.pullRequest) ?? getMergeRefFailure(options, latest);
		if (latestFailure != null) return { ok: false, reason: latestFailure };
		if (!sameIdentifier(source?.sha, options.expectedSourceSha)) return { ok: false, reason: 'source-changed' };
		if (target == null || !sameIdentifier(target.sha, options.expectedTargetSha)) {
			return { ok: false, reason: 'target-changed' };
		}
		if (!getAllowedStrategies(target, checks).includes(options.strategy)) {
			return { ok: false, reason: 'policy-blocked' };
		}

		const blocked = getBlockingCheckFailure(checks);
		if (blocked != null) return { ok: false, reason: blocked };

		const dispatchedAt = Date.now();
		const result = await this.send(
			options,
			'POST',
			`${this.pullRequestUrl(options.number)}/merge?async=false`,
			{ type: 'pullrequest', merge_strategy: options.strategy },
			{ pending: latest.pullRequest },
		);
		const mergeTaskId = result.ok && result.status === 'pending' ? result.mergeTaskId : undefined;
		return this.recordUnsettled(key, result, {
			attemptId: uuid(),
			accountId: this.accountId,
			dispatchedAt: dispatchedAt,
			action: 'merge',
			number: options.number,
			...(mergeTaskId !== undefined && { mergeTaskId: mergeTaskId }),
		});
	}

	release(options: BitbucketPullRequestWriteReleaseOptions): Promise<BitbucketPullRequestWriteReleaseResult> {
		if (options.action === 'create') {
			const key = getCreateKey(this.repository.repositoryId, options.sourceBranch);
			return this.ledger.run(key, async () => {
				const held = this.ledger.get(key);
				// KEEP: an ok release must mean Core holds no attempt here, or a host could drop its own durable barrier.
				if (held != null && held.attemptId !== options.attemptId) {
					return this.refuseRelease('conflict', held);
				}

				const matches = held != null;
				const target = held?.action === 'create' ? held.targetBranch : undefined;
				const evidence = await this.readCreateEvidence(key, options.sourceBranch);
				const only =
					evidence.open.length === 1 && isPositiveInt32(evidence.open[0]) ? evidence.open[0] : undefined;
				const shown = evidence.landed ?? only;
				// KEEP: only the receipt's own PR is evidence; another open PR keeps the attempt, as it can still land once that PR closes.
				if (evidence.open.length && evidence.landed === undefined) {
					const pullRequest = await this.readShownPullRequest(shown, options.sourceBranch, target);
					return { ok: false, reason: 'conflict', pullRequest: pullRequest };
				}

				const settled = matches && evidence.unsettled == null;
				const released = settled || this.ledger.release(key, options.attemptId);
				if (evidence.landed !== undefined) {
					const pullRequest = await this.readShownPullRequest(shown, options.sourceBranch, target);
					return { ok: true, released: released, observed: 'pull-request-open', pullRequest: pullRequest };
				}
				if (evidence.closed != null && matches) {
					const pullRequest = isAttemptPullRequest(evidence.closed, options.sourceBranch, target)
						? evidence.closed
						: undefined;
					return { ok: true, released: released, observed: 'pull-request-closed', pullRequest: pullRequest };
				}

				return { ok: true, released: released, observed: 'no-open-pull-request' };
			});
		}

		const key = getMergeKey(this.repository.repositoryId, options.number);
		return this.ledger.run(key, async () => {
			const held = this.ledger.get(key);
			// KEEP: the held write's own task id is authoritative; the host's only stands in when Core holds none.
			const heldTaskId = held?.action === 'merge' ? held.mergeTaskId : undefined;
			if (
				held != null &&
				heldTaskId != null &&
				options.mergeTaskId != null &&
				options.mergeTaskId !== heldTaskId
			) {
				return this.refuseRelease('invalid-input', held);
			}
			if (held != null && held.attemptId !== options.attemptId) {
				return this.refuseRelease('conflict', held);
			}

			const matches = held != null;

			const { pullRequest } = await this.readPullRequest(options.number);
			if (pullRequest.state !== 'open') {
				this.ledger.settle(key);
				return { ok: true, released: matches, observed: 'pull-request-closed', pullRequest: pullRequest };
			}
			if (pullRequest.queued) return { ok: false, reason: 'conflict' };

			const mergeTaskId = heldTaskId ?? options.mergeTaskId;
			if (mergeTaskId != null) {
				const task = await this.readMergeTaskForRelease(options.number, mergeTaskId);
				if (task !== 'expired') return { ok: false, reason: task };
			}

			return {
				ok: true,
				released: this.ledger.release(key, options.attemptId),
				observed: 'pull-request-open',
				pullRequest: pullRequest,
			};
		});
	}

	// KEEP: Bitbucket answers a bare PENDING for an unknown or expired task too, so only that one may release.
	private async readMergeTaskForRelease(
		number: number,
		mergeTaskId: string,
	): Promise<'expired' | 'conflict' | 'outcome-unknown'> {
		const key = getMergeKey(this.repository.repositoryId, number);
		let task: RawMergeTask | undefined;
		try {
			({ body: task } = await this.request<RawMergeTask>({
				url: `${this.pullRequestUrl(number)}/merge/task-status/${seg(mergeTaskId)}`,
				headers: this.headers,
				redirect: 'error',
			}));
		} catch (ex) {
			const refusal = getBitbucketMergeRefusal(ex);
			if (refusal == null) throw ex;
			if (refusal === 'invalid-input') throw new BitbucketPullRequestWriteError(refusal);
			if (refusal !== 'conflict' && refusal !== 'policy-blocked') return 'outcome-unknown';

			this.ledger.settleMergeTask(key, mergeTaskId);
			return 'conflict';
		}

		if (task == null || typeof task !== 'object') return 'outcome-unknown';
		if (task.task_status === 'SUCCESS') {
			this.ledger.settleMergeTask(key, mergeTaskId);
			return 'conflict';
		}
		if (task.task_status !== 'PENDING') return 'outcome-unknown';
		if (task.queued_pullrequest == null) return 'expired';

		return this.isQueuedPullRequest(task.queued_pullrequest, number) ? 'conflict' : 'outcome-unknown';
	}

	async readMergeStatus(
		options: BitbucketPullRequestMergeStatusOptions,
	): Promise<BitbucketPullRequestMergeStatusResult> {
		const key = getMergeKey(this.repository.repositoryId, options.number);
		let task: RawMergeTask | undefined;
		let refusal: FailureReason | undefined;
		try {
			({ body: task } = await this.request<RawMergeTask>({
				url: `${this.pullRequestUrl(options.number)}/merge/task-status/${seg(options.mergeTaskId)}`,
				headers: this.headers,
				redirect: 'error',
			}));
		} catch (ex) {
			refusal = getBitbucketMergeRefusal(ex);
			if (refusal == null) throw ex;
		}
		if (refusal === 'invalid-input') return { ok: false, reason: refusal };

		if (refusal === 'conflict' || refusal === 'policy-blocked') {
			this.ledger.settleMergeTask(key, options.mergeTaskId);
			const snapshot = await this.readPullRequest(options.number).catch(() => undefined);
			if (snapshot != null && snapshot.pullRequest.state !== 'open') {
				this.ledger.settle(key);
			}
			return {
				ok: true,
				status: 'failed',
				reason: refusal,
				...(snapshot != null && { pullRequest: snapshot.pullRequest }),
			};
		}
		if (refusal != null) return { ok: false, reason: refusal };

		if (task?.task_status === 'SUCCESS') {
			const merged = this.getApprovedMergeResult(task.merge_result, options);
			if (merged != null) {
				this.ledger.settleMergeTask(key, options.mergeTaskId);
				return { ok: true, status: 'merged', pullRequest: merged };
			}
		}

		const { pullRequest } = await this.readPullRequest(options.number);
		if (pullRequest.state !== 'open') {
			this.ledger.settle(key);
		}

		// SEE: unknown or expired task ids answer PENDING; only the task's own queued_pullrequest proves this one.
		// https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-merge-task-status-task-id-get
		return task?.task_status === 'PENDING' && this.isQueuedPullRequest(task.queued_pullrequest, options.number)
			? { ok: true, status: 'pending', pullRequest: pullRequest }
			: { ok: false, reason: 'outcome-unknown' };
	}

	private getApprovedMergeResult(
		raw: RawPullRequest | undefined,
		options: BitbucketPullRequestMergeStatusOptions,
	): BitbucketWrittenPullRequest | undefined {
		if (raw == null) return undefined;

		let read: PullRequestRead;
		try {
			read = this.toPullRequestRead(raw, options.number);
		} catch {
			return undefined;
		}

		const { pullRequest } = read;
		return pullRequest.state === 'merged' &&
			pullRequest.sourceBranch === options.expectedSourceBranch &&
			pullRequest.targetBranch === options.expectedTargetBranch &&
			isApprovedSource(options.expectedSourceSha, read)
			? pullRequest
			: undefined;
	}

	private isQueuedPullRequest(queued: RawMergeTask['queued_pullrequest'], number: number): boolean {
		const pullRequest = queued?.pullrequest;
		const repositoryId = pullRequest?.destination?.repository?.uuid;
		return (
			queued?.type === 'queued_pullrequest' &&
			pullRequest?.id === number &&
			(repositoryId == null || sameIdentifier(repositoryId, this.repository.repositoryId))
		);
	}

	private async getMergeTarget(
		read: PullRequestRead,
	): Promise<{ merge: BitbucketPullRequestMergeCapability; pullRequest: BitbucketWrittenPullRequest }> {
		const { pullRequest } = read;
		const stateFailure = getMergeStateFailure(pullRequest);
		if (stateFailure != null) {
			return { merge: { kind: 'unavailable', reason: stateFailure }, pullRequest: pullRequest };
		}

		try {
			const [source, target] = await Promise.all([
				this.readBranch(pullRequest.sourceBranch),
				this.readBranch(pullRequest.targetBranch),
			]);
			const snapshot = {
				...pullRequest,
				...(source != null && { sourceSha: source.sha }),
				...(target != null && { targetSha: target.sha }),
			};
			if (source == null || read.sourceHash == null || !source.sha.toLowerCase().startsWith(read.sourceHash)) {
				return { merge: { kind: 'unavailable', reason: 'source-changed' }, pullRequest: snapshot };
			}
			if (target == null) {
				return { merge: { kind: 'unavailable', reason: 'target-changed' }, pullRequest: snapshot };
			}

			const checks = await this.readMergeabilityChecks(pullRequest.number);
			const strategies = getAllowedStrategies(target, checks);
			const blocked = strategies.length ? getBlockingCheckFailure(checks) : 'policy-blocked';
			if (blocked != null) return { merge: { kind: 'unavailable', reason: blocked }, pullRequest: snapshot };

			const defaultStrategy = strategies.find(strategy => strategy === target.defaultStrategy);
			return {
				merge: {
					kind: 'available',
					strategies: strategies,
					...(defaultStrategy !== undefined && { defaultStrategy: defaultStrategy }),
				},
				pullRequest: snapshot,
			};
		} catch (ex) {
			return {
				merge: { kind: 'unavailable', reason: toBitbucketPullRequestWriteFailure(ex).reason },
				pullRequest: pullRequest,
			};
		}
	}

	private pullRequestUrl(number: number): string {
		return `${this.repoUrl}/pullrequests/${number}`;
	}

	private async readPullRequest(number: number): Promise<PullRequestRead> {
		const { body: raw } = await this.request<RawPullRequest>({
			url: this.pullRequestUrl(number),
			headers: this.headers,
			redirect: 'error',
		});
		return this.toPullRequestRead(raw, number);
	}

	private toPullRequestRead(raw: RawPullRequest, number?: number): PullRequestRead {
		if (!sameIdentifier(raw?.destination?.repository?.uuid, this.repository.repositoryId)) {
			throw new BitbucketPullRequestWriteError('not-found');
		}

		const { id, title, description, source, destination } = raw;
		const state = typeof raw.state === 'string' ? raw.state.toLowerCase() : undefined;
		const sourceBranch = source?.branch?.name;
		const targetBranch = destination?.branch?.name;
		const sourceHash = source?.commit?.hash;
		if (
			!isPositiveInt32(id) ||
			(number !== undefined && id !== number) ||
			typeof title !== 'string' ||
			(description != null && typeof description !== 'string') ||
			(state !== 'open' && state !== 'merged' && state !== 'declined' && state !== 'superseded') ||
			typeof sourceBranch !== 'string' ||
			sourceBranch.length === 0 ||
			typeof targetBranch !== 'string' ||
			targetBranch.length === 0
		) {
			throw new BitbucketPullRequestWriteError('unknown');
		}

		const sourceRepository = source?.repository?.uuid;
		return {
			sourceHash:
				typeof sourceHash === 'string' && /^[\da-f]{7,40}$/i.test(sourceHash)
					? sourceHash.toLowerCase()
					: undefined,
			pullRequest: {
				repository: this.repository,
				number: id,
				url: `${webUrl}/${seg(this.repository.workspaceSlug)}/${seg(this.repository.repositorySlug)}/pull-requests/${id}`,
				title: title,
				description: description ?? '',
				state: state,
				draft: raw.draft === true,
				queued: raw.queued === true,
				isCrossRepository: !sameIdentifier(sourceRepository, this.repository.repositoryId),
				sourceBranch: sourceBranch,
				targetBranch: targetBranch,
			},
		};
	}

	private async readBranch(name: string): Promise<TargetBranch | undefined> {
		let branch: RawBranch;
		try {
			({ body: branch } = await this.request<RawBranch>({
				url: `${this.repoUrl}/refs/branches/${seg(name)}`,
				headers: this.headers,
				redirect: 'error',
			}));
		} catch (ex) {
			if (toBitbucketPullRequestWriteFailure(ex).reason === 'not-found') return undefined;

			throw ex;
		}

		const sha = branch?.target?.hash;
		if (branch?.name !== name || !isCommitSha(sha)) throw new BitbucketPullRequestWriteError('unknown');

		return {
			sha: sha,
			strategies: toStrategies(branch.merge_strategies),
			defaultStrategy:
				typeof branch.default_merge_strategy === 'string' ? branch.default_merge_strategy : undefined,
		};
	}

	private async readMergeabilityChecks(number: number): Promise<RawMergeabilityCheck[]> {
		const { body } = await this.request<{ values?: unknown }>({
			url: `${this.pullRequestUrl(number)}/mergeability/checks`,
			headers: this.headers,
			redirect: 'error',
		});
		const values = body?.values;
		if (!Array.isArray(values) || values.some(check => check == null || typeof check !== 'object')) {
			throw new BitbucketPullRequestWriteError('unknown');
		}

		return values as RawMergeabilityCheck[];
	}

	private getOpenPullRequestsFromQuery(branch: string): URLSearchParams {
		// SEE: https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-get
		const escapedBranch = branch.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
		// SEE: live Bitbucket Cloud ignores the `state` parameter once `q` is set, so the state goes in `q`.
		return new URLSearchParams({
			q: `source.branch.name="${escapedBranch}" AND state="OPEN"`,
			fields: 'next,values.id,values.state,values.source.repository.uuid',
			pagelen: '50',
		});
	}

	private async scanPullRequests(
		query: URLSearchParams,
		visit: (pr: RawPullRequest) => boolean,
	): Promise<number | undefined> {
		let url = `${this.repoUrl}/pullrequests?${query.toString()}`;
		const seen = new Set<string>();
		let serverTime: number | undefined;
		while (true) {
			seen.add(url);
			const response = await this.request<{ values?: unknown; next?: unknown }>({
				url: url,
				headers: this.headers,
				redirect: 'error',
			});
			serverTime ??= getServerTime(response.headers);
			const { values, next } = response.body ?? {};
			if (!Array.isArray(values)) throw new BitbucketPullRequestWriteError('unknown');
			if ((values as RawPullRequest[]).some(pr => visit(pr))) return serverTime;
			if (next == null) return serverTime;
			if (typeof next !== 'string' || !next.startsWith(`${apiUrl}/`) || seen.has(next)) {
				throw new BitbucketPullRequestWriteError('unknown');
			}

			url = next;
		}
	}

	private getMergeTaskId(number: number, headers: Record<string, unknown>): string | undefined {
		const location = getResponseHeader(headers, 'location');
		if (typeof location !== 'string' || !URL.canParse(location, apiUrl)) return undefined;

		const url = new URL(location, apiUrl);
		const match = /^\/2\.0\/repositories\/([^/]+)\/([^/]+)\/pullrequests\/(\d+)\/merge\/task-status\/([^/]+)$/.exec(
			url.pathname,
		);
		if (url.origin !== new URL(apiUrl).origin || url.search !== '' || match == null) return undefined;

		const [, workspace, repository, id, taskId] = match.map(part => safeDecode(part));
		const { workspaceId, workspaceSlug, repositoryId, repositorySlug } = this.repository;
		return Number(id) === number &&
			(sameIdentifier(workspace, workspaceId) || sameIdentifier(workspace, workspaceSlug)) &&
			(sameIdentifier(repository, repositoryId) || sameIdentifier(repository, repositorySlug)) &&
			isBitbucketMergeTaskId(taskId)
			? taskId
			: undefined;
	}

	private send(
		options: BitbucketPullRequestWriteOptions,
		method: 'POST' | 'PUT',
		url: string,
		body?: object,
		context?: SendContext & { pending?: undefined },
	): Promise<SettledResult>;
	private send(
		options: BitbucketPullRequestWriteOptions,
		method: 'POST' | 'PUT',
		url: string,
		body: object,
		context: SendContext & { pending: BitbucketWrittenPullRequest },
	): Promise<SentResult>;
	private async send(
		options: BitbucketPullRequestWriteOptions,
		method: 'POST' | 'PUT',
		url: string,
		body?: object,
		context?: SendContext & { pending?: BitbucketWrittenPullRequest },
	): Promise<SentResult> {
		const pending = context?.pending;
		if (!(await this.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

		let response: { status: number; body: RawPullRequest; headers: Record<string, unknown> };
		try {
			response = await this.request<RawPullRequest>({
				url: url,
				method: method,
				headers: body == null ? this.headers : { ...this.headers, 'Content-Type': 'application/json' },
				body: body == null ? undefined : JSON.stringify(body),
				redirect: 'error',
			});
		} catch (ex) {
			return toBitbucketPullRequestWriteFailure(ex, { action: options.action });
		}

		if (options.action === 'merge' && response.status === 202 && pending != null) {
			const mergeTaskId = this.getMergeTaskId(options.number, response.headers);
			return {
				ok: true,
				status: 'pending',
				pullRequest: pending,
				...(mergeTaskId !== undefined && { mergeTaskId: mergeTaskId }),
			};
		}

		let read: PullRequestRead;
		try {
			read = this.toPullRequestRead(response.body, options.action === 'create' ? undefined : options.number);
		} catch {
			return { ok: false, reason: 'outcome-unknown' };
		}
		context?.onReceipt?.(read.pullRequest);

		const status = getReceiptStatus(options, response, read, this.accountId, context?.createdNotBefore);
		return status === undefined
			? { ok: false, reason: 'outcome-unknown' }
			: { ok: true, status: status, pullRequest: read.pullRequest };
	}
}

function getAllowedStrategies(
	target: TargetBranch,
	checks: RawMergeabilityCheck[],
): BitbucketPullRequestMergeStrategy[] {
	const queued = checks.some(check => check.type === 'merge_queue_check' && check.required === true);
	return queued ? target.strategies.filter(strategy => queueStrategies.includes(strategy)) : target.strategies;
}

function safeDecode(value: string): string | undefined {
	try {
		return decodeURIComponent(value);
	} catch {
		return undefined;
	}
}

function isApprovedSource(expectedSourceSha: string, read: PullRequestRead): boolean {
	return read.sourceHash != null && expectedSourceSha.toLowerCase().startsWith(read.sourceHash);
}

function sameText(actual: string, expected: string): boolean {
	return actual.replaceAll('\r\n', '\n').trim() === expected.replaceAll('\r\n', '\n').trim();
}

function getServerTime(headers: Record<string, unknown> | undefined): number | undefined {
	const date = getResponseHeader(headers, 'date');
	if (typeof date !== 'string') return undefined;

	const time = Date.parse(date);
	return Number.isNaN(time) ? undefined : Math.floor(time / 1000) * 1000;
}

function isCreatedSince(raw: RawPullRequest, accountId: string, notBefore: number | undefined): boolean {
	if (notBefore == null || !sameIdentifier(raw.author?.uuid, accountId)) return false;
	if (typeof raw.created_on !== 'string') return false;

	const createdOn = Date.parse(raw.created_on);
	return !Number.isNaN(createdOn) && createdOn >= notBefore;
}

function getReceiptStatus(
	options: BitbucketPullRequestWriteOptions,
	response: { status: number; body: RawPullRequest },
	read: PullRequestRead,
	accountId: string,
	createdNotBefore: number | undefined,
): WriteStatus | undefined {
	const { pullRequest } = read;
	switch (options.action) {
		case 'create':
			// KEEP: Bitbucket upserts; an open PR from the branch made in the preflight's second or after it can still pass here.
			return response.status === 201 &&
				isCreatedSince(response.body, accountId, createdNotBefore) &&
				pullRequest.state === 'open' &&
				!pullRequest.isCrossRepository &&
				pullRequest.sourceBranch === options.sourceBranch &&
				pullRequest.targetBranch === options.targetBranch &&
				sameText(pullRequest.title, options.title) &&
				(options.description === undefined || sameText(pullRequest.description, options.description))
				? 'created'
				: undefined;
		case 'edit':
			return pullRequest.state === 'open' &&
				(options.title === undefined || sameText(pullRequest.title, options.title)) &&
				(options.description === undefined || sameText(pullRequest.description, options.description))
				? 'updated'
				: undefined;
		case 'decline':
			return pullRequest.state === 'declined' ? 'declined' : undefined;
		case 'merge':
			if (
				pullRequest.sourceBranch !== options.expectedSourceBranch ||
				pullRequest.targetBranch !== options.expectedTargetBranch
			) {
				return undefined;
			}
			if (pullRequest.state === 'merged') {
				// KEEP: Bitbucket has no compare-and-swap, so a source pushed after the last read may be what merged.
				return isApprovedSource(options.expectedSourceSha, read) ? 'merged' : undefined;
			}

			return pullRequest.state === 'open' && pullRequest.queued ? 'pending' : undefined;
	}
}
