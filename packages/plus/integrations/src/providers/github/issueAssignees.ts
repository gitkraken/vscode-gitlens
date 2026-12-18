import type { GitHubIssueAddress, GitHubIssueAssigneeTarget } from '@gitlens/git-github/api/issueWrites.js';
import {
	isGitHubIssueRepository,
	issueWriteFailure,
	isValidGitHubIssueAddress,
} from '@gitlens/git-github/api/issueWrites.js';
import type { ResponseHeaders } from '../../errors.js';
import { getResponseHeader, isRateLimitResponse } from '../../errors.js';
import type {
	GitHubIssueAssignableUsersOptions,
	GitHubIssueAssignableUsersResult,
	GitHubIssueAssignee,
	GitHubIssueAssigneeFailure,
	GitHubIssueAssigneesResolveOptions,
	GitHubIssueAssigneesResult,
	GitHubIssueAssigneesWriteOptions,
} from '../../models/githubIssueAssignees.js';
import { AnonymousResponseError, getProviderResponseBodyMessage } from '../providerErrors.js';

type Page = { repositoryNodeId: string; users: GitHubIssueAssignee[]; nextCursor?: string };
type Target = GitHubIssueAssigneesResolveOptions | GitHubIssueAssigneesWriteOptions;

const maxCandidatePages = 10;

function validId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function validLogins(logins: string[]): boolean {
	return (
		Array.isArray(logins) &&
		logins.length > 0 &&
		logins.length <= 10 &&
		[...logins].every(login => validId(login) && !/\s/.test(login)) &&
		new Set(logins.map(login => login.toLowerCase())).size === logins.length
	);
}

function pinned(options: GitHubIssueAssignableUsersOptions | Target): boolean {
	return validId(options.expectedConnectionProof) && validId(options.expectedRepositoryNodeId);
}

function failure(reason: GitHubIssueAssigneeFailure['reason']): GitHubIssueAssigneeFailure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

export function toAssigneeFailure(
	ex: unknown,
	dispatched: boolean,
	onUnauthorized: () => void,
): GitHubIssueAssigneeFailure {
	const error = ex as
		| {
				response?: { status?: number; headers?: ResponseHeaders; body?: unknown };
				graphQLErrors?: { type?: string; path?: unknown[] }[];
		  }
		| undefined;
	const response = error?.response;
	const status = response?.status;
	const errors = Array.isArray(error?.graphQLErrors) ? error.graphQLErrors : [];
	let reason = issueWriteFailure(ex).reason;
	if (dispatched && errors.some(item => item?.path != null && item.path.length > 1)) {
		return { ok: false, reason: 'unknown' };
	}

	if (status === 401) {
		onUnauthorized();
	}

	if (status === 401 || AnonymousResponseError.is(ex)) {
		reason = 'no-connection';
	} else if (
		status === 429 ||
		errors.some(item => item?.type === 'RATE_LIMITED' || item?.type === 'RATE_LIMIT') ||
		(status === 403 &&
			(getResponseHeader(response?.headers, 'retry-after') != null ||
				getResponseHeader(response?.headers, 'x-ratelimit-remaining') === '0' ||
				isRateLimitResponse({ status: status, message: getProviderResponseBodyMessage(response?.body) })))
	) {
		reason = 'rate-limit';
	} else if (status === 403 || errors[0]?.type === 'FORBIDDEN' || errors[0]?.type === 'INSUFFICIENT_SCOPES') {
		reason = 'forbidden';
	} else if (status === 404 || status === 410 || errors[0]?.type === 'NOT_FOUND') {
		reason = 'not-found';
	} else if (
		status === 400 ||
		status === 422 ||
		errors[0]?.type === 'BAD_USER_INPUT' ||
		errors[0]?.type === 'UNPROCESSABLE'
	) {
		reason = 'invalid-input';
	}

	return dispatched ? { ok: false, reason: reason } : failure(reason);
}

function matches(account: GitHubIssueAssignee, login: string): boolean {
	return account.login.toLowerCase() === login.toLowerCase();
}

export class GitHubIssueAssignees {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (
			input: GitHubIssueAddress,
			checkPermission: boolean,
		) => Promise<GitHubIssueAssigneeTarget>,
		private readonly readPage: (
			options: Pick<GitHubIssueAssignableUsersOptions, 'owner' | 'repo' | 'query' | 'cursor' | 'limit'>,
		) => Promise<Page>,
		private readonly dispatch: (action: 'add' | 'remove', issueId: string, ids: string[]) => Promise<void>,
	) {}

	async list(options: GitHubIssueAssignableUsersOptions): Promise<GitHubIssueAssignableUsersResult> {
		if (
			!isGitHubIssueRepository(options) ||
			(options.cursor !== undefined && (!validId(options.cursor) || !pinned(options))) ||
			(options.query !== undefined && !validId(options.query)) ||
			(options.limit !== undefined &&
				(!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100))
		) {
			return failure('invalid-input');
		}

		const page = await this.readPage(options);
		if (
			options.expectedRepositoryNodeId !== undefined &&
			options.expectedRepositoryNodeId !== page.repositoryNodeId
		) {
			return failure('not-found');
		}

		return { ok: true, connectionProof: this.connectionProof, ...page };
	}

	async resolve(options: GitHubIssueAssigneesResolveOptions): Promise<GitHubIssueAssigneesResult> {
		if (
			!isValidGitHubIssueAddress(options) ||
			(options.action === undefined
				? options.logins !== undefined
				: (options.action !== 'add' && options.action !== 'remove') || !validLogins(options.logins))
		) {
			return failure('invalid-input');
		}

		const target = await this.readIssue(options, options.action !== undefined);
		if (!target.ok) return failure(target.reason);
		if (
			options.expectedRepositoryNodeId !== undefined &&
			options.expectedRepositoryNodeId !== target.repositoryNodeId
		) {
			return failure('not-found');
		}

		const selected: GitHubIssueAssignee[] = [];
		for (const login of options.logins ?? []) {
			const current = target.assignees.find(user => matches(user, login));
			if (options.action === 'remove') {
				if (current == null) return failure('not-assigned');

				selected.push(current);
				continue;
			}

			const candidate = await this.findAssignable(options, target.repositoryNodeId, login);
			if ('ok' in candidate) return candidate;
			if (current != null && current.nodeId !== candidate.nodeId) return failure('not-assignable');

			selected.push(candidate);
		}

		const ids = new Set([...target.assignees, ...selected].map(user => user.nodeId));
		if (ids.size > 10 || new Set(selected.map(user => user.nodeId)).size !== selected.length) {
			return failure('invalid-input');
		}

		return { ...target, connectionProof: this.connectionProof, selected: selected };
	}

	private async findAssignable(
		options: GitHubIssueAssigneesResolveOptions,
		repositoryNodeId: string,
		login: string,
	): Promise<GitHubIssueAssignee | GitHubIssueAssigneeFailure> {
		const seen = new Set<string>();
		let cursor: string | undefined;
		do {
			if (!(await this.isCurrent())) return failure('no-connection');

			const page = await this.readPage({
				owner: options.owner,
				repo: options.repo,
				query: login,
				cursor: cursor,
				limit: 100,
			});
			if (page.repositoryNodeId !== repositoryNodeId) return failure('not-found');

			const account = page.users.find(user => matches(user, login));
			if (account != null) return account;

			cursor = page.nextCursor;
			if (cursor == null) return failure('not-assignable');
			if (seen.has(cursor)) return failure('unknown');

			seen.add(cursor);
		} while (seen.size < maxCandidatePages);

		return failure('unknown');
	}

	async write(options: GitHubIssueAssigneesWriteOptions): Promise<GitHubIssueAssigneesResult> {
		if (
			!pinned(options) ||
			!validId(options.expectedNodeId) ||
			!Array.isArray(options.assignees) ||
			options.assignees.length > 10 ||
			[...options.assignees].some(user => !validId(user?.nodeId)) ||
			(options.action !== 'add' && options.action !== 'remove')
		) {
			return failure('invalid-input');
		}

		const before = await this.resolve({ ...options, logins: options.assignees.map(user => user.login) });
		if (!before.ok) return before;
		if (before.issue.nodeId !== options.expectedNodeId) return failure('not-found');
		if (before.selected.some((user, i) => user.nodeId !== options.assignees[i].nodeId)) {
			return failure(options.action === 'add' ? 'not-assignable' : 'not-assigned');
		}

		const current = new Set(before.assignees.map(user => user.nodeId));
		const ids = before.selected
			.map(user => user.nodeId)
			.filter(id => options.action === 'remove' || !current.has(id));
		if (!ids.length) return before;
		if (!(await this.isCurrent())) return failure('no-connection');

		await this.dispatch(options.action, before.issue.nodeId, ids);
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.readIssue(options, false).catch(() => undefined);
		if (
			!after?.ok ||
			after.issue.nodeId !== before.issue.nodeId ||
			after.repositoryNodeId !== before.repositoryNodeId
		) {
			return uncertain;
		}

		const confirmed = new Set(after.assignees.map(user => user.nodeId));
		if (
			before.selected.some(user => confirmed.has(user.nodeId) !== (options.action === 'add')) ||
			before.assignees.some(user => !ids.includes(user.nodeId) && !confirmed.has(user.nodeId))
		) {
			return uncertain;
		}

		return { ...after, connectionProof: this.connectionProof, selected: before.selected };
	}
}
