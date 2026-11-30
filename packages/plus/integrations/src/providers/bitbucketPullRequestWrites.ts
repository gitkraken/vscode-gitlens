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
	BitbucketPullRequestWriteResult,
	BitbucketPullRequestWriteTargetResult,
	BitbucketWrittenPullRequest,
} from '../models/bitbucketPullRequestWrites.js';
import {
	BitbucketPullRequestWriteError,
	getBitbucketMergeRefusal,
	toBitbucketPullRequestWriteFailure,
} from './bitbucketPullRequestWriteErrors.js';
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
const mergeTaskIdPattern = /^[\w.:-]{1,256}$/;
const createLocks = new Map<string, Promise<void>>();

type FailureReason = BitbucketPullRequestWriteFailure['reason'];
type MergeOptions = Extract<BitbucketPullRequestWriteOptions, { action: 'merge' }>;
type WriteStatus = Extract<BitbucketPullRequestWriteResult, { ok: true }>['status'];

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

function withCreateLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const run = (createLocks.get(key) ?? Promise.resolve()).then(fn);
	const settled = run.then(
		() => undefined,
		() => undefined,
	);
	createLocks.set(key, settled);
	void settled.then(() => {
		if (createLocks.get(key) === settled) {
			createLocks.delete(key);
		}
	});
	return run;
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
		const { merge, pullRequest } = await this.getMergeTarget(read);
		return {
			ok: true,
			accountId: this.accountId,
			pullRequest: pullRequest,
			capabilities: { edit: open, decline: open, reopen: false, merge: merge },
		};
	}

	async write(options: BitbucketPullRequestWriteOptions): Promise<BitbucketPullRequestWriteResult> {
		if (options.action === 'create') return this.create(options);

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
			case 'merge':
				return this.merge(options, current);
		}
	}

	private create(
		options: Extract<BitbucketPullRequestWriteOptions, { action: 'create' }>,
	): Promise<BitbucketPullRequestWriteResult> {
		// KEEP: Bitbucket upserts by source branch, so this process sends one create per branch at a time.
		return withCreateLock(`${this.repository.repositoryId.toLowerCase()}\n${options.sourceBranch}`, () =>
			this.createUnlocked(options),
		);
	}

	private async createUnlocked(
		options: Extract<BitbucketPullRequestWriteOptions, { action: 'create' }>,
	): Promise<BitbucketPullRequestWriteResult> {
		const [source, target] = await Promise.all([
			this.readBranch(options.sourceBranch),
			this.readBranch(options.targetBranch),
		]);
		if (source == null || target == null) return { ok: false, reason: 'not-found' };

		// KEEP: Bitbucket updates an open pull request from the same source branch instead of creating one.
		if (await this.hasOpenPullRequestFrom(options.sourceBranch)) return { ok: false, reason: 'conflict' };

		return this.send(options, 'POST', `${this.repoUrl}/pullrequests`, {
			title: options.title,
			description: options.description,
			source: { branch: { name: options.sourceBranch } },
			destination: { branch: { name: options.targetBranch } },
		});
	}

	private async merge(options: MergeOptions, current: PullRequestRead): Promise<BitbucketPullRequestWriteResult> {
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

		return this.send(
			options,
			'POST',
			`${this.pullRequestUrl(options.number)}/merge?async=false`,
			{ type: 'pullrequest', merge_strategy: options.strategy },
			latest.pullRequest,
		);
	}

	async readMergeStatus(
		options: BitbucketPullRequestMergeStatusOptions,
	): Promise<BitbucketPullRequestMergeStatusResult> {
		let task: { task_status?: unknown; merge_result?: RawPullRequest } | undefined;
		let refusal: FailureReason | undefined;
		try {
			({ body: task } = await this.request<{ task_status?: unknown; merge_result?: RawPullRequest }>({
				url: `${this.pullRequestUrl(options.number)}/merge/task-status/${seg(options.mergeTaskId)}`,
				headers: this.headers,
				redirect: 'error',
			}));
		} catch (ex) {
			refusal = getBitbucketMergeRefusal(ex);
			if (refusal == null) throw ex;
		}

		if (task?.task_status === 'SUCCESS' && task.merge_result != null) {
			let merged: BitbucketPullRequestMergeStatusResult | undefined;
			try {
				merged = getMergedStatus(options, this.toPullRequestRead(task.merge_result, options.number));
			} catch {}
			if (merged != null) return merged;
		}

		// SEE: unknown or expired task ids answer PENDING, so only a queued pull request proves a pending merge.
		// https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-merge-task-status-task-id-get
		const read = await this.readPullRequest(options.number);
		const { pullRequest } = read;
		if (pullRequest.state === 'merged') {
			return getMergedStatus(options, read) ?? { ok: false, reason: 'outcome-unknown' };
		}
		if (pullRequest.state !== 'open') {
			return { ok: true, status: 'failed', reason: 'conflict', pullRequest: pullRequest };
		}
		if (refusal === 'invalid-input' || refusal === 'outcome-unknown') return { ok: false, reason: refusal };
		if (refusal != null) {
			return pullRequest.queued
				? { ok: false, reason: 'outcome-unknown' }
				: { ok: true, status: 'failed', reason: refusal, pullRequest: pullRequest };
		}

		return task?.task_status === 'PENDING' && pullRequest.queued
			? { ok: true, status: 'pending', pullRequest: pullRequest }
			: { ok: false, reason: 'outcome-unknown' };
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

	private async hasOpenPullRequestFrom(branch: string): Promise<boolean> {
		const query = new URLSearchParams({
			q: `source.branch.name="${branch}" AND state="OPEN"`,
			fields: 'next,values.id,values.source.repository.uuid',
			pagelen: '50',
		});
		let url = `${this.repoUrl}/pullrequests?${query.toString()}`;
		const seen = new Set<string>();
		while (true) {
			seen.add(url);
			const response = await this.request<{ values?: unknown; next?: unknown }>({
				url: url,
				headers: this.headers,
				redirect: 'error',
			});
			const { values, next } = response.body ?? {};
			if (!Array.isArray(values)) throw new BitbucketPullRequestWriteError('unknown');
			if (
				values.some((pr: RawPullRequest) =>
					sameIdentifier(pr?.source?.repository?.uuid, this.repository.repositoryId),
				)
			) {
				return true;
			}
			if (next == null) return false;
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

	private async send(
		options: BitbucketPullRequestWriteOptions,
		method: 'POST' | 'PUT',
		url: string,
		body?: object,
		pending?: BitbucketWrittenPullRequest,
	): Promise<BitbucketPullRequestWriteResult> {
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

		const status = getReceiptStatus(options, response, read, this.accountId);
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

const freshCreateWindowMs = 5_000;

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

function getMergedStatus(
	options: BitbucketPullRequestMergeStatusOptions,
	read: PullRequestRead,
): BitbucketPullRequestMergeStatusResult | undefined {
	if (read.pullRequest.state !== 'merged') return undefined;

	return isApprovedSource(options.expectedSourceSha, read)
		? { ok: true, status: 'merged', pullRequest: read.pullRequest }
		: { ok: false, reason: 'outcome-unknown' };
}

function sameText(actual: string, expected: string): boolean {
	return actual.replaceAll('\r\n', '\n').trim() === expected.replaceAll('\r\n', '\n').trim();
}

function isFreshPullRequest(raw: RawPullRequest, accountId: string): boolean {
	if (!sameIdentifier(raw.author?.uuid, accountId)) return false;
	if (typeof raw.created_on !== 'string' || typeof raw.updated_on !== 'string') return false;

	// KEEP: tolerate skew between created_on and updated_on; equality misreports real creates as outcome-unknown.
	const elapsed = Date.parse(raw.updated_on) - Date.parse(raw.created_on);
	return elapsed >= 0 && elapsed <= freshCreateWindowMs;
}

function getReceiptStatus(
	options: BitbucketPullRequestWriteOptions,
	response: { status: number; body: RawPullRequest },
	read: PullRequestRead,
	accountId: string,
): WriteStatus | undefined {
	const { pullRequest } = read;
	switch (options.action) {
		case 'create':
			// KEEP: a create Bitbucket turned into an update of a raced open pull request must not report created.
			return response.status === 201 &&
				isFreshPullRequest(response.body, accountId) &&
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
