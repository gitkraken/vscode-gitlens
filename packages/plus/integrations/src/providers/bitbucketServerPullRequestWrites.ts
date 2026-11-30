import { getResponseHeader } from '../errors.js';
import type {
	BitbucketServerPullRequestActionCapability,
	BitbucketServerPullRequestCreateCapabilityResult,
	BitbucketServerPullRequestMergeCapability,
	BitbucketServerPullRequestRepository,
	BitbucketServerPullRequestWriteFailure,
	BitbucketServerPullRequestWriteOptions,
	BitbucketServerPullRequestWriteResult,
	BitbucketServerPullRequestWriteScope,
	BitbucketServerPullRequestWriteTargetResult,
	BitbucketServerWrittenPullRequest,
} from '../models/bitbucketServerPullRequestWrites.js';
import {
	BitbucketServerPullRequestWriteError,
	getBitbucketServerErrorDetail,
	toBitbucketServerPullRequestWriteFailure,
	toVetoes,
} from './bitbucketServerPullRequestWriteErrors.js';
import type { ProviderRequestFunction } from './models.js';
import { isBranchName, isCommitSha, isPositiveInt32, isWriteIdentifier, sameIdentifier } from './utils/writeInputs.js';

// SEE: https://docs.atlassian.com/bitbucket-server/rest/5.1.0/bitbucket-rest.html (first to document DELETE)
const deleteSince = [5, 1] as const;
// SEE: https://dac-static.atlassian.com/server/bitbucket/8.17.swagger.v3.json (first to define `draft`)
const draftSince = [8, 17] as const;
const projectKeyPattern = /^~?[\w.@+-]+$/;
const slugPattern = /^[\w.-]+$/;
const accountIdPattern = /^\d{1,19}$/;
const strategyIdPattern = /^[\w-]{1,64}$/;

type FailureReason = BitbucketServerPullRequestWriteFailure['reason'];
type Failure = Extract<BitbucketServerPullRequestWriteResult, { ok: false }>;
type CreateOptions = Extract<BitbucketServerPullRequestWriteOptions, { action: 'create' }>;
type EditOptions = Extract<BitbucketServerPullRequestWriteOptions, { action: 'edit' }>;
type MergeOptions = Extract<BitbucketServerPullRequestWriteOptions, { action: 'merge' }>;
type ExistingOptions = Exclude<BitbucketServerPullRequestWriteOptions, CreateOptions>;
type Version = readonly [number, number];

type RawRef = {
	id?: unknown;
	latestCommit?: unknown;
	repository?: { id?: unknown; slug?: unknown; project?: { key?: unknown } | null } | null;
};

type RawPullRequest = {
	id?: unknown;
	version?: unknown;
	title?: unknown;
	description?: unknown;
	state?: unknown;
	draft?: unknown;
	author?: { user?: { id?: unknown } | null } | null;
	reviewers?: unknown;
	fromRef?: RawRef | null;
	toRef?: RawRef | null;
};

type RawRepository = {
	id?: unknown;
	slug?: unknown;
	name?: unknown;
	project?: { id?: unknown; key?: unknown } | null;
};

type RawMergeability = { canMerge?: unknown; conflicted?: unknown; outcome?: unknown; vetoes?: unknown };

type PullRequestRead = {
	pullRequest: BitbucketServerWrittenPullRequest;
	reviewers: { user: { name: string } }[];
	sourceRepository: { projectKey: string; slug: string } | undefined;
};

type MergeStrategies = { strategies: string[]; defaultStrategy?: string };

type ServerTransport = {
	request: ProviderRequestFunction;
	accessToken: string;
	installationUrl: string;
	connectionId: string;
	isSessionCurrent: () => Promise<boolean>;
};

function isProjectKey(value: unknown): value is string {
	return typeof value === 'string' && projectKeyPattern.test(value) && !/^~?\.{1,2}$/.test(value);
}

function isRepositorySlug(value: unknown): value is string {
	return typeof value === 'string' && slugPattern.test(value) && !/^\.\.?$/.test(value);
}

function isVersionNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function isTitle(title: unknown): title is string {
	return typeof title === 'string' && title.trim().length > 0;
}

function isBaseUrl(value: unknown): value is string {
	if (typeof value !== 'string' || !isWriteIdentifier(value)) return false;

	const url = URL.parse(/^[a-z][a-z\d+\-.]*:\/\//i.test(value) ? value : `https://${value}`);
	return (
		(url?.protocol === 'https:' || url?.protocol === 'http:') &&
		!url.username &&
		!url.password &&
		!url.search &&
		!url.hash
	);
}

function seg(value: string): string {
	return encodeURIComponent(value);
}

function toBranchRef(branch: string): string {
	return `refs/heads/${branch}`;
}

function parseVersion(value: unknown): Version | undefined {
	const match = typeof value === 'string' ? /^(\d+)\.(\d+)/.exec(value) : null;
	return match == null ? undefined : [Number(match[1]), Number(match[2])];
}

function isAtLeast(version: Version, since: Version): boolean {
	return version[0] > since[0] || (version[0] === since[0] && version[1] >= since[1]);
}

function sameText(actual: string, expected: string): boolean {
	return actual.replaceAll('\r\n', '\n').trim() === expected.replaceAll('\r\n', '\n').trim();
}

export function isBitbucketServerPullRequestScope(options: BitbucketServerPullRequestWriteScope): boolean {
	return (
		options.providerId === 'bitbucket-server' &&
		isWriteIdentifier(options.connectionId) &&
		(options.domain === undefined || isWriteIdentifier(options.domain)) &&
		isBaseUrl(options.baseUrl) &&
		isProjectKey(options.projectKey) &&
		isRepositorySlug(options.repositorySlug) &&
		(options.expectedAccountId === undefined ||
			(typeof options.expectedAccountId === 'string' && accountIdPattern.test(options.expectedAccountId)))
	);
}

export function isBitbucketServerPullRequestWrite(options: BitbucketServerPullRequestWriteOptions): boolean {
	if (
		!isBitbucketServerPullRequestScope(options) ||
		typeof options.expectedAccountId !== 'string' ||
		!isPositiveInt32(options.repositoryId)
	) {
		return false;
	}

	if (options.action === 'create') {
		return (
			isBranchName(options.sourceBranch) &&
			isBranchName(options.targetBranch) &&
			options.sourceBranch !== options.targetBranch &&
			isTitle(options.title) &&
			(options.description === undefined || typeof options.description === 'string') &&
			(options.draft === undefined || typeof options.draft === 'boolean')
		);
	}

	if (!isPositiveInt32(options.number) || !isVersionNumber(options.expectedVersion)) return false;

	switch (options.action) {
		case 'edit':
			return (
				(options.title !== undefined || options.description !== undefined) &&
				(options.title === undefined || isTitle(options.title)) &&
				(options.description === undefined || typeof options.description === 'string')
			);
		case 'decline':
		case 'reopen':
		case 'delete':
			return true;
		case 'merge':
			return (
				(options.strategy === undefined ||
					(typeof options.strategy === 'string' && strategyIdPattern.test(options.strategy))) &&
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

export class BitbucketServerPullRequestWriter {
	static async connect(
		transport: ServerTransport,
		options: BitbucketServerPullRequestWriteScope,
	): Promise<BitbucketServerPullRequestWriter> {
		const apiUrl = `${transport.installationUrl}/rest/api/1.0`;
		const headers = { Authorization: `Bearer ${transport.accessToken}` };
		const [{ body: properties }, repoResponse] = await Promise.all([
			transport.request<{ version?: unknown }>({
				url: `${apiUrl}/application-properties`,
				headers: headers,
				redirect: 'error',
			}),
			transport.request<RawRepository>({
				url: `${apiUrl}/projects/${seg(options.projectKey)}/repos/${seg(options.repositorySlug)}`,
				headers: headers,
				redirect: 'error',
			}),
		]);
		const serverVersion = typeof properties?.version === 'string' ? properties.version : undefined;
		const version = parseVersion(serverVersion);
		if (serverVersion == null || version == null) throw new BitbucketServerPullRequestWriteError('unknown');

		const accountId = getResponseHeader(repoResponse.headers, 'x-auserid');
		if (
			typeof accountId !== 'string' ||
			!accountIdPattern.test(accountId) ||
			(options.expectedAccountId !== undefined && accountId !== options.expectedAccountId)
		) {
			throw new BitbucketServerPullRequestWriteError('no-connection');
		}

		const repo = repoResponse.body;
		const project = repo?.project;
		if (
			!isPositiveInt32(repo?.id) ||
			!isRepositorySlug(repo.slug) ||
			typeof repo.name !== 'string' ||
			!isPositiveInt32(project?.id) ||
			!isProjectKey(project.key) ||
			!sameIdentifier(project.key, options.projectKey) ||
			!sameIdentifier(repo.slug, options.repositorySlug)
		) {
			throw new BitbucketServerPullRequestWriteError('not-found');
		}

		return new BitbucketServerPullRequestWriter(transport, apiUrl, headers, accountId, version, {
			providerId: options.providerId,
			connectionId: transport.connectionId,
			baseUrl: transport.installationUrl,
			serverVersion: serverVersion,
			projectId: project.id,
			projectKey: project.key,
			repositoryId: repo.id,
			repositorySlug: repo.slug,
			repositoryName: repo.name,
		});
	}

	private readonly repoUrl: string;

	private constructor(
		private readonly transport: ServerTransport,
		private readonly apiUrl: string,
		private readonly headers: { Authorization: string },
		private readonly accountId: string,
		private readonly version: Version,
		private readonly repository: BitbucketServerPullRequestRepository,
	) {
		this.repoUrl = `${apiUrl}/projects/${seg(repository.projectKey)}/repos/${seg(repository.repositorySlug)}`;
	}

	async getCreateCapability(): Promise<BitbucketServerPullRequestCreateCapabilityResult> {
		const defaultBranch = await this.readDefaultBranch();
		return {
			ok: true,
			accountId: this.accountId,
			repository: this.repository,
			...(defaultBranch !== undefined && { defaultBranch: defaultBranch }),
			draft: isAtLeast(this.version, draftSince),
		};
	}

	async resolveTarget(number: number): Promise<BitbucketServerPullRequestWriteTargetResult> {
		if (!isPositiveInt32(number)) return { ok: false, reason: 'invalid-input' };

		const read = await this.readPullRequest(number);
		const { pullRequest } = read;
		const open = pullRequest.state === 'open';
		return {
			ok: true,
			accountId: this.accountId,
			pullRequest: pullRequest,
			capabilities: {
				edit: open,
				decline: open,
				reopen: pullRequest.state === 'declined',
				delete: this.getDeleteCapability(pullRequest),
				merge: await this.getMergeCapability(read),
			},
		};
	}

	write(options: BitbucketServerPullRequestWriteOptions): Promise<BitbucketServerPullRequestWriteResult> {
		if (options.repositoryId !== this.repository.repositoryId) {
			return Promise.resolve({ ok: false, reason: 'not-found' });
		}
		if (options.action === 'create') return this.create(options);

		return this.writeExisting(options);
	}

	private async create(options: CreateOptions): Promise<BitbucketServerPullRequestWriteResult> {
		if (options.draft === true && !isAtLeast(this.version, draftSince)) return { ok: false, reason: 'unsupported' };

		const [source, target] = await Promise.all([
			this.readBranchTip(this.repoUrl, options.sourceBranch),
			this.readBranchTip(this.repoUrl, options.targetBranch),
		]);
		if (source == null || target == null) return { ok: false, reason: 'not-found' };

		const ref = (branch: string) => ({
			id: toBranchRef(branch),
			repository: { slug: this.repository.repositorySlug, project: { key: this.repository.projectKey } },
		});
		const sent = await this.send(options, 'POST', `${this.repoUrl}/pull-requests`, {
			title: options.title,
			...(options.description !== undefined && { description: options.description }),
			...(options.draft === true && { draft: true }),
			fromRef: ref(options.sourceBranch),
			toRef: ref(options.targetBranch),
		});
		if (!sent.ok) {
			const { existing, ...failure } = sent;
			return failure.reason === 'conflict'
				? { ...failure, ...(await this.findOpenPullRequest(options, existing)) }
				: failure;
		}

		const read = this.toReadOrUndefined(sent.body);
		if (read == null) return { ok: false, reason: 'outcome-unknown' };

		const { pullRequest } = read;
		return sent.status === 201 &&
			pullRequest.state === 'open' &&
			pullRequest.authorId === this.accountId &&
			!pullRequest.isCrossRepository &&
			pullRequest.sourceBranch === options.sourceBranch &&
			pullRequest.targetBranch === options.targetBranch &&
			sameText(pullRequest.title, options.title) &&
			(options.description === undefined || sameText(pullRequest.description, options.description))
			? { ok: true, status: 'created', pullRequest: pullRequest }
			: { ok: false, reason: 'outcome-unknown' };
	}

	private async findOpenPullRequest(
		options: CreateOptions,
		reported: unknown,
	): Promise<{ pullRequest?: BitbucketServerWrittenPullRequest }> {
		const matches = (read: PullRequestRead | undefined): read is PullRequestRead =>
			read?.pullRequest.state === 'open' &&
			!read.pullRequest.isCrossRepository &&
			read.pullRequest.sourceBranch === options.sourceBranch &&
			read.pullRequest.targetBranch === options.targetBranch;

		const existing = this.toReadOrUndefined(reported);
		if (matches(existing)) return { pullRequest: existing.pullRequest };

		// KEEP: the extra read only enriches a refusal already decided; failing it must not change the result.
		try {
			const query = new URLSearchParams({
				state: 'OPEN',
				direction: 'OUTGOING',
				at: toBranchRef(options.sourceBranch),
				limit: '100',
			});
			const { body } = await this.transport.request<{ values?: unknown }>({
				url: `${this.repoUrl}/pull-requests?${query.toString()}`,
				headers: this.headers,
				redirect: 'error',
			});
			const values: unknown[] = Array.isArray(body?.values) ? body.values : [];
			const found = values.map(raw => this.toReadOrUndefined(raw)).find(read => matches(read));
			return found != null ? { pullRequest: found.pullRequest } : {};
		} catch {
			return {};
		}
	}

	private async writeExisting(options: ExistingOptions): Promise<BitbucketServerPullRequestWriteResult> {
		const read = await this.readPullRequest(options.number);
		const { pullRequest } = read;
		if (pullRequest.version !== options.expectedVersion) return { ok: false, reason: 'stale-version' };

		const url = this.pullRequestUrl(options.number);
		const versioned = `?version=${options.expectedVersion}`;
		switch (options.action) {
			case 'edit':
				if (pullRequest.state !== 'open') return { ok: false, reason: 'conflict' };

				return this.edit(options, read);
			case 'decline':
				if (pullRequest.state !== 'open') return { ok: false, reason: 'conflict' };

				return this.sendForReceipt(options, 'POST', `${url}/decline${versioned}`, {}, read =>
					read.pullRequest.state === 'declined' ? 'declined' : undefined,
				);
			case 'reopen':
				if (pullRequest.state !== 'declined') return { ok: false, reason: 'conflict' };

				return this.sendForReceipt(options, 'POST', `${url}/reopen${versioned}`, {}, read =>
					read.pullRequest.state === 'open' ? 'reopened' : undefined,
				);
			case 'delete': {
				const capability = this.getDeleteCapability(pullRequest);
				if (capability.kind === 'unavailable') return { ok: false, reason: capability.reason };

				const sent = await this.send(options, 'DELETE', url, { version: options.expectedVersion });
				if (!sent.ok) return sent;

				return sent.status === 204 || sent.status === 200
					? { ok: true, status: 'deleted', number: options.number }
					: { ok: false, reason: 'outcome-unknown' };
			}
			case 'merge':
				return this.merge(options, read);
		}
	}

	private edit(options: EditOptions, read: PullRequestRead): Promise<BitbucketServerPullRequestWriteResult> {
		const { pullRequest } = read;
		const title = options.title ?? pullRequest.title;
		const description = options.description ?? pullRequest.description;
		// SEE: live DC 8.19.9, a PUT without `reviewers` removes every reviewer; omitted fields otherwise stay.
		return this.sendForReceipt(
			options,
			'PUT',
			this.pullRequestUrl(options.number),
			{
				version: options.expectedVersion,
				title: title,
				description: description,
				reviewers: read.reviewers,
			},
			receipt =>
				receipt.pullRequest.state === 'open' &&
				sameText(receipt.pullRequest.title, title) &&
				sameText(receipt.pullRequest.description, description)
					? 'updated'
					: undefined,
		);
	}

	private async merge(options: MergeOptions, read: PullRequestRead): Promise<BitbucketServerPullRequestWriteResult> {
		const { pullRequest } = read;
		const stateFailure = getMergeStateFailure(pullRequest);
		if (stateFailure != null) return { ok: false, reason: stateFailure };
		if (pullRequest.sourceBranch !== options.expectedSourceBranch) return { ok: false, reason: 'source-changed' };
		if (pullRequest.targetBranch !== options.expectedTargetBranch) return { ok: false, reason: 'target-changed' };
		if (!sameIdentifier(pullRequest.sourceSha, options.expectedSourceSha)) {
			return { ok: false, reason: 'source-changed' };
		}

		const sourceRepoUrl =
			read.sourceRepository == null
				? undefined
				: `${this.apiUrl}/projects/${seg(read.sourceRepository.projectKey)}/repos/${seg(read.sourceRepository.slug)}`;
		if (sourceRepoUrl == null) return { ok: false, reason: 'source-changed' };

		const [source, target, mergeability, strategies] = await Promise.all([
			this.readBranchTip(sourceRepoUrl, pullRequest.sourceBranch),
			this.readBranchTip(this.repoUrl, pullRequest.targetBranch),
			this.readMergeability(options.number),
			this.readMergeStrategies(),
		]);
		if (!sameIdentifier(source, options.expectedSourceSha)) return { ok: false, reason: 'source-changed' };
		if (!sameIdentifier(target, options.expectedTargetSha)) return { ok: false, reason: 'target-changed' };

		const blocked = getMergeabilityFailure(mergeability);
		if (blocked != null) return blocked;
		if (options.strategy !== undefined && !strategies.strategies.includes(options.strategy)) {
			return { ok: false, reason: 'policy-blocked' };
		}

		return this.sendForReceipt(
			options,
			'POST',
			`${this.pullRequestUrl(options.number)}/merge?version=${options.expectedVersion}`,
			options.strategy !== undefined ? { strategyId: options.strategy } : {},
			receipt =>
				receipt.pullRequest.state === 'merged' &&
				receipt.pullRequest.sourceBranch === options.expectedSourceBranch &&
				receipt.pullRequest.targetBranch === options.expectedTargetBranch &&
				// KEEP: a source pushed before Bitbucket rescoped the pull request may be what merged.
				sameIdentifier(receipt.pullRequest.sourceSha, options.expectedSourceSha)
					? 'merged'
					: undefined,
		);
	}

	private getDeleteCapability(
		pullRequest: BitbucketServerWrittenPullRequest,
	): BitbucketServerPullRequestActionCapability {
		if (!isAtLeast(this.version, deleteSince)) return { kind: 'unavailable', reason: 'unsupported' };
		if (pullRequest.state === 'merged') return { kind: 'unavailable', reason: 'conflict' };

		return { kind: 'available' };
	}

	private async getMergeCapability(read: PullRequestRead): Promise<BitbucketServerPullRequestMergeCapability> {
		const stateFailure = getMergeStateFailure(read.pullRequest);
		if (stateFailure != null) return { kind: 'unavailable', reason: stateFailure };

		try {
			const [mergeability, strategies] = await Promise.all([
				this.readMergeability(read.pullRequest.number),
				this.readMergeStrategies(),
			]);
			const blocked = getMergeabilityFailure(mergeability);
			if (blocked != null) {
				return {
					kind: 'unavailable',
					reason: blocked.reason,
					...(blocked.vetoes?.length && { vetoes: blocked.vetoes }),
				};
			}

			return { kind: 'available', ...strategies };
		} catch (ex) {
			return { kind: 'unavailable', reason: toBitbucketServerPullRequestWriteFailure(ex).reason };
		}
	}

	private pullRequestUrl(number: number): string {
		return `${this.repoUrl}/pull-requests/${number}`;
	}

	private async readPullRequest(number: number): Promise<PullRequestRead> {
		const { body } = await this.transport.request<RawPullRequest>({
			url: this.pullRequestUrl(number),
			headers: this.headers,
			redirect: 'error',
		});
		return this.toPullRequestRead(body, number);
	}

	private toReadOrUndefined(raw: unknown, number?: number): PullRequestRead | undefined {
		try {
			return this.toPullRequestRead(raw as RawPullRequest, number);
		} catch {
			return undefined;
		}
	}

	private toPullRequestRead(raw: RawPullRequest | undefined, number?: number): PullRequestRead {
		if (raw?.toRef?.repository?.id !== this.repository.repositoryId) {
			throw new BitbucketServerPullRequestWriteError('not-found');
		}

		const { id, version, title, description, fromRef, toRef } = raw;
		const state = typeof raw.state === 'string' ? raw.state.toLowerCase() : undefined;
		const sourceBranch = getBranchName(fromRef?.id);
		const targetBranch = getBranchName(toRef?.id);
		if (
			!isPositiveInt32(id) ||
			(number !== undefined && id !== number) ||
			!isVersionNumber(version) ||
			typeof title !== 'string' ||
			(description != null && typeof description !== 'string') ||
			(state !== 'open' && state !== 'declined' && state !== 'merged') ||
			sourceBranch == null ||
			targetBranch == null
		) {
			throw new BitbucketServerPullRequestWriteError('unknown');
		}

		const sourceRepo = fromRef?.repository;
		const sourceProjectKey = sourceRepo?.project?.key;
		const authorId = raw.author?.user?.id;
		const { projectKey, repositorySlug, baseUrl } = this.repository;
		return {
			pullRequest: {
				repository: this.repository,
				number: id,
				version: version,
				url: `${baseUrl}/projects/${seg(projectKey)}/repos/${seg(repositorySlug)}/pull-requests/${id}`,
				title: title,
				description: description ?? '',
				state: state,
				draft: raw.draft === true,
				isCrossRepository: sourceRepo?.id !== this.repository.repositoryId,
				...(typeof authorId === 'number' && { authorId: String(authorId) }),
				sourceBranch: sourceBranch,
				targetBranch: targetBranch,
				...(isCommitSha(fromRef?.latestCommit) && { sourceSha: fromRef.latestCommit.toLowerCase() }),
				...(isCommitSha(toRef?.latestCommit) && { targetSha: toRef.latestCommit.toLowerCase() }),
			},
			reviewers: toReviewers(raw.reviewers),
			sourceRepository:
				isProjectKey(sourceProjectKey) && isRepositorySlug(sourceRepo?.slug)
					? { projectKey: sourceProjectKey, slug: sourceRepo.slug }
					: undefined,
		};
	}

	private async readBranchTip(repoUrl: string, branch: string): Promise<string | undefined> {
		const query = new URLSearchParams({ filterText: branch, boostMatches: 'true', details: 'false', limit: '25' });
		const { body } = await this.transport.request<{ values?: unknown }>({
			url: `${repoUrl}/branches?${query.toString()}`,
			headers: this.headers,
			redirect: 'error',
		});
		if (!Array.isArray(body?.values)) throw new BitbucketServerPullRequestWriteError('unknown');

		const ref = toBranchRef(branch);
		const match = (body.values as { id?: unknown; latestCommit?: unknown }[]).find(value => value?.id === ref);
		if (match == null) return undefined;
		if (!isCommitSha(match.latestCommit)) throw new BitbucketServerPullRequestWriteError('unknown');

		return match.latestCommit.toLowerCase();
	}

	private async readDefaultBranch(): Promise<string | undefined> {
		try {
			const { body } = await this.transport.request<{ id?: unknown }>({
				url: `${this.repoUrl}/default-branch`,
				headers: this.headers,
				redirect: 'error',
			});
			return getBranchName(body?.id);
		} catch {
			return undefined;
		}
	}

	private async readMergeability(number: number): Promise<RawMergeability> {
		const { body } = await this.transport.request<RawMergeability>({
			url: `${this.pullRequestUrl(number)}/merge`,
			headers: this.headers,
			redirect: 'error',
		});
		if (body == null || typeof body !== 'object') throw new BitbucketServerPullRequestWriteError('unknown');

		return body;
	}

	private async readMergeStrategies(): Promise<MergeStrategies> {
		let settings: { mergeConfig?: { defaultStrategy?: unknown; strategies?: unknown } | null } | undefined;
		try {
			({ body: settings } = await this.transport.request<typeof settings>({
				url: `${this.repoUrl}/settings/pull-requests`,
				headers: this.headers,
				redirect: 'error',
			}));
		} catch (ex) {
			const { reason } = toBitbucketServerPullRequestWriteFailure(ex);
			if (reason === 'forbidden' || reason === 'not-found') return { strategies: [] };

			throw ex;
		}

		const config = settings?.mergeConfig;
		const strategies = Array.isArray(config?.strategies)
			? (config.strategies as { id?: unknown; enabled?: unknown }[]).flatMap(strategy =>
					strategy?.enabled === true && typeof strategy.id === 'string' && strategyIdPattern.test(strategy.id)
						? [strategy.id]
						: [],
				)
			: [];
		const defaultStrategy = (config?.defaultStrategy as { id?: unknown } | null | undefined)?.id;
		return {
			strategies: strategies,
			...(typeof defaultStrategy === 'string' &&
				strategies.includes(defaultStrategy) && { defaultStrategy: defaultStrategy }),
		};
	}

	private async sendForReceipt(
		options: ExistingOptions,
		method: 'POST' | 'PUT',
		url: string,
		body: object,
		getStatus: (receipt: PullRequestRead) => 'updated' | 'declined' | 'reopened' | 'merged' | undefined,
	): Promise<BitbucketServerPullRequestWriteResult> {
		const sent = await this.send(options, method, url, body);
		if (!sent.ok) return sent;

		const receipt = this.toReadOrUndefined(sent.body, options.number);
		if (receipt == null || receipt.pullRequest.version === options.expectedVersion) {
			return { ok: false, reason: 'outcome-unknown' };
		}

		const status = getStatus(receipt);
		return status === undefined
			? { ok: false, reason: 'outcome-unknown' }
			: { ok: true, status: status, pullRequest: receipt.pullRequest };
	}

	private async send(
		options: BitbucketServerPullRequestWriteOptions,
		method: 'POST' | 'PUT' | 'DELETE',
		url: string,
		body: object,
	): Promise<{ ok: true; status: number; body: unknown } | (Failure & { existing?: unknown })> {
		if (!(await this.transport.isSessionCurrent())) return { ok: false, reason: 'no-connection' };

		try {
			const response = await this.transport.request<unknown>({
				url: url,
				method: method,
				headers: { ...this.headers, 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				redirect: 'error',
			});
			return { ok: true, status: response.status, body: response.body };
		} catch (ex) {
			const failure = toBitbucketServerPullRequestWriteFailure(ex, options.action);
			const detail = getBitbucketServerErrorDetail(ex);
			return {
				...failure,
				...(failure.reason === 'policy-blocked' && detail.vetoes.length && { vetoes: detail.vetoes }),
				...(options.action === 'create' &&
					failure.reason === 'conflict' &&
					detail.existingPullRequest != null && { existing: detail.existingPullRequest }),
			};
		}
	}
}

function getBranchName(refId: unknown): string | undefined {
	if (typeof refId !== 'string' || !refId.startsWith('refs/heads/')) return undefined;

	const name = refId.slice('refs/heads/'.length);
	return isBranchName(name) ? name : undefined;
}

function toReviewers(value: unknown): { user: { name: string } }[] {
	if (!Array.isArray(value)) return [];

	return value.flatMap((reviewer: { user?: { name?: unknown } | null } | null) =>
		typeof reviewer?.user?.name === 'string' ? [{ user: { name: reviewer.user.name } }] : [],
	);
}

function getMergeStateFailure(pullRequest: BitbucketServerWrittenPullRequest): FailureReason | undefined {
	if (pullRequest.state !== 'open') return 'conflict';
	if (pullRequest.draft) return 'policy-blocked';

	return undefined;
}

function getMergeabilityFailure(mergeability: RawMergeability): Failure | undefined {
	if (mergeability.conflicted === true || mergeability.outcome === 'CONFLICTED') {
		return { ok: false, reason: 'conflict' };
	}

	const vetoes = toVetoes(mergeability.vetoes);
	if (vetoes.length || mergeability.canMerge === false) {
		return { ok: false, reason: 'policy-blocked', ...(vetoes.length && { vetoes: vetoes }) };
	}

	return undefined;
}
