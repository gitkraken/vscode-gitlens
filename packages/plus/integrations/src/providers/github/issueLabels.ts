import type {
	GitHubIssueAddress,
	GitHubIssueLabelTarget,
	GitHubRepositoryLabels,
	IssueWriteResult,
} from '@gitlens/git-github/api/issueWrites.js';
import { isGitHubIssueRepository, isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubIssueLabelsListOptions,
	GitHubIssueLabelsListResult,
	GitHubIssueLabelsResolveOptions,
	GitHubIssueLabelsResult,
	GitHubIssueLabelsWriteOptions,
} from '../../models/githubIssueLabels.js';
import { pinned, validId } from './issueSelection.js';

type Failure = Extract<IssueWriteResult, { ok: false }>;

function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

function validSelection(ids: string[]): boolean {
	return (
		Array.isArray(ids) &&
		ids.length > 0 &&
		ids.length <= 100 &&
		[...ids].every(validId) &&
		new Set(ids).size === ids.length
	);
}

export class GitHubIssueLabels {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (
			input: GitHubIssueAddress,
			checkPermission: boolean,
		) => Promise<GitHubIssueLabelTarget>,
		private readonly readPage: (
			options: GitHubIssueLabelsListOptions,
		) => Promise<{ ids: string[]; nextCursor?: string }>,
		private readonly readLabels: (
			options: Pick<GitHubIssueAddress, 'owner' | 'repo'>,
			ids: string[],
		) => Promise<GitHubRepositoryLabels>,
		private readonly dispatch: (action: 'add' | 'remove', issueId: string, ids: string[]) => Promise<void>,
	) {}

	async list(options: GitHubIssueLabelsListOptions): Promise<GitHubIssueLabelsListResult> {
		if (
			!isGitHubIssueRepository(options) ||
			(options.cursor !== undefined && (!validId(options.cursor) || !pinned(options)))
		) {
			return failure('invalid-input');
		}

		const page = await this.readPage(options);
		if (page.ids.length && !validSelection(page.ids)) return failure('unknown');
		if (!(await this.isCurrent())) return failure('no-connection');

		const result = await this.readLabels(options, page.ids);
		if (!result.ok) return failure(result.reason);
		if (
			options.expectedRepositoryNodeId !== undefined &&
			options.expectedRepositoryNodeId !== result.repositoryNodeId
		) {
			return failure('not-found');
		}

		return {
			...result,
			connectionProof: this.connectionProof,
			...(page.nextCursor && { nextCursor: page.nextCursor }),
		};
	}

	async resolve(options: GitHubIssueLabelsResolveOptions): Promise<GitHubIssueLabelsResult> {
		if (
			!isValidGitHubIssueAddress(options) ||
			(options.action === undefined
				? options.labelNodeIds !== undefined
				: (options.action !== 'add' && options.action !== 'remove') || !validSelection(options.labelNodeIds))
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
		if (options.action === undefined) return { ...target, connectionProof: this.connectionProof, selected: [] };
		if (!(await this.isCurrent())) return failure('no-connection');

		const selection = await this.readLabels(options, options.labelNodeIds);
		if (!selection.ok) return failure(selection.reason);
		if (selection.repositoryNodeId !== target.repositoryNodeId) return failure('not-found');

		const current = new Map(target.labels.map(label => [label.nodeId, label.name]));
		if (selection.labels.some(label => current.has(label.nodeId) && current.get(label.nodeId) !== label.name)) {
			return failure('not-found');
		}

		return { ...target, connectionProof: this.connectionProof, selected: selection.labels };
	}

	async write(options: GitHubIssueLabelsWriteOptions): Promise<GitHubIssueLabelsResult> {
		if (
			!pinned(options) ||
			!validId(options.expectedNodeId) ||
			(options.action !== 'add' && options.action !== 'remove') ||
			!Array.isArray(options.labels) ||
			options.labels.length > 100 ||
			[...options.labels].some(label => !validId(label?.name))
		) {
			return failure('invalid-input');
		}

		const request = { ...options, labelNodeIds: options.labels.map(label => label.nodeId) };
		const before = await this.resolve(request);
		if (!before.ok) return before;
		if (before.selected.some((label, i) => label.name !== options.labels[i].name)) return failure('not-found');

		const current = new Set(before.labels.map(label => label.nodeId));
		const adding = options.action === 'add';
		const ids = request.labelNodeIds.filter(id => current.has(id) !== adding);
		if (!ids.length) return before;
		if (!(await this.isCurrent())) return failure('no-connection');

		await this.dispatch(options.action, before.issue.nodeId, ids);
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolve(request).catch(() => undefined);
		if (!after?.ok || after.selected.some((label, i) => label.name !== before.selected[i].name)) return uncertain;

		const confirmed = new Set(after.labels.map(label => label.nodeId));
		if (
			request.labelNodeIds.some(id => confirmed.has(id) !== adding) ||
			before.labels.some(label => !ids.includes(label.nodeId) && !confirmed.has(label.nodeId))
		) {
			return uncertain;
		}

		return after;
	}
}
