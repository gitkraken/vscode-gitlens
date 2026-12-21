import type {
	GitHubIssueAddress,
	GitHubIssueMilestoneTarget,
	IssueWriteResult,
} from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubIssueMilestoneResolveOptions,
	GitHubIssueMilestoneResult,
	GitHubIssueMilestonesListOptions,
	GitHubIssueMilestonesListResult,
	GitHubIssueMilestoneWriteOptions,
} from '../../models/githubIssueMilestone.js';
import { pinned, validId } from './issueSelection.js';

type Failure = Extract<IssueWriteResult, { ok: false }>;
function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

export class GitHubIssueMilestones {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (
			input: GitHubIssueAddress,
			ids: string[],
			checkPermission: boolean,
		) => Promise<GitHubIssueMilestoneTarget>,
		private readonly readPage: (
			input: GitHubIssueMilestonesListOptions,
		) => Promise<{ ids: string[]; nextCursor?: string }>,
		private readonly dispatch: (input: GitHubIssueMilestoneWriteOptions) => Promise<void>,
	) {}

	async list(input: GitHubIssueMilestonesListOptions): Promise<GitHubIssueMilestonesListResult> {
		if (
			!isValidGitHubIssueAddress(input) ||
			(input.cursor !== undefined && (!validId(input.cursor) || !pinned(input) || !validId(input.expectedNodeId)))
		) {
			return failure('invalid-input');
		}

		const page = await this.readPage(input);
		if (page.ids.length > 100 || !page.ids.every(validId) || new Set(page.ids).size !== page.ids.length) {
			return failure('unknown');
		}
		if (!(await this.isCurrent())) return failure('no-connection');

		const result = await this.readIssue(input, page.ids, false);
		if (!result.ok) return failure(result.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			input.expectedRepositoryNodeId !== result.repositoryNodeId
		) {
			return failure('not-found');
		}

		return {
			...result,
			connectionProof: this.connectionProof,
			...(page.nextCursor && { nextCursor: page.nextCursor }),
		};
	}

	async resolve(input: GitHubIssueMilestoneResolveOptions): Promise<GitHubIssueMilestoneResult> {
		const id = input.milestoneNodeId;
		if (!isValidGitHubIssueAddress(input) || (id != null && !validId(id))) return failure('invalid-input');

		const result = await this.readIssue(input, id == null ? [] : [id], id !== undefined);
		if (!result.ok) return failure(result.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			input.expectedRepositoryNodeId !== result.repositoryNodeId
		) {
			return failure('not-found');
		}

		const { milestones, ...target } = result;
		return { ...target, connectionProof: this.connectionProof, selected: milestones[0] ?? null };
	}

	async write(input: GitHubIssueMilestoneWriteOptions): Promise<GitHubIssueMilestoneResult> {
		const { milestone, expectedCurrentNodeId } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedNodeId) ||
			(expectedCurrentNodeId !== null && !validId(expectedCurrentNodeId)) ||
			(milestone !== null &&
				(!validId(milestone?.nodeId) ||
					!Number.isSafeInteger(milestone.number) ||
					typeof milestone.title !== 'string' ||
					!milestone.title.trim()))
		) {
			return failure('invalid-input');
		}

		const id = milestone?.nodeId ?? null;
		const before = await this.resolve({ ...input, milestoneNodeId: id });
		if (!before.ok) return before;
		if (before.selected?.number !== milestone?.number || before.selected?.title !== milestone?.title) {
			return failure('not-found');
		}

		const current = before.current?.nodeId ?? null;
		if (current === id) return before;
		if (current !== expectedCurrentNodeId) return failure('not-found');
		if (!(await this.isCurrent())) return failure('no-connection');

		await this.dispatch({ ...input, expectedNodeId: before.issue.nodeId, milestone: before.selected });
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolve({ ...input, milestoneNodeId: undefined }).catch(() => undefined);
		if (!after?.ok || (after.current?.nodeId ?? null) !== id) return uncertain;

		return { ...after, selected: after.current };
	}
}
