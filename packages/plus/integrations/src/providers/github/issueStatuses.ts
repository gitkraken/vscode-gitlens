import type {
	GitHubIssueStatusContext,
	GitHubIssueStatusMutation,
	GitHubIssueStatusSnapshot,
	GitHubPlanningStatus,
} from '@gitkraken/provider-apis';
import type { GitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import { areEqual } from '@gitlens/utils/object.js';
import type {
	GitHubIssueStatus,
	GitHubIssueStatusesListOptions,
	GitHubIssueStatusesListResult,
	GitHubIssueStatusResolveOptions,
	GitHubIssueStatusResult,
	GitHubIssueStatusTarget,
	GitHubIssueStatusWriteOptions,
} from '../../models/githubIssueStatus.js';
import { pinned, validId } from './issueSelection.js';

type Failure = Extract<GitHubIssueStatusResult, { ok: false }>;
function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

function target(issue: NonNullable<GitHubIssueStatusSnapshot['duplicateOf']>): GitHubIssueStatusTarget {
	const [owner, repo] = issue.repository.nameWithOwner.split('/');
	return {
		owner: owner,
		repo: repo,
		number: issue.number,
		nodeId: issue.id,
		repositoryNodeId: issue.repository.id,
		url: issue.url,
	};
}

const reasons = {
	COMPLETED: 'completed',
	NOT_PLANNED: 'not_planned',
	DUPLICATE: 'duplicate',
	REOPENED: 'reopened',
} as const;

function canTransition(issue: GitHubIssueStatusSnapshot, option: GitHubPlanningStatus): boolean {
	const { state, stateReason } = option.category;
	if (issue.state !== state) return state === 'CLOSED' ? issue.viewerCanClose : issue.viewerCanReopen;
	if (state === 'CLOSED' && issue.stateReason !== stateReason) return issue.viewerCanClose && issue.viewerCanReopen;

	return true;
}

function canMarkDuplicate(issue: GitHubIssueStatusSnapshot): boolean {
	return issue.stateReason !== 'DUPLICATE' && issue.duplicateOf === null;
}

function state(
	value: Pick<GitHubIssueStatusSnapshot, 'state' | 'stateReason'>,
): Pick<GitHubIssueStatus, 'state' | 'stateReason'> {
	return {
		state: value.state === 'OPEN' ? 'open' : 'closed',
		stateReason: value.stateReason === null ? null : reasons[value.stateReason],
	};
}

function status(value: GitHubPlanningStatus): GitHubIssueStatus {
	return { nodeId: value.id, name: value.name, category: value.category.key, ...state(value.category) };
}

function snapshot(issue: GitHubIssueStatusSnapshot): GitHubIssueStatusWriteOptions['expected'] {
	return {
		...state(issue),
		current: issue.status ? status(issue.status) : null,
		duplicateOf: issue.duplicateOf ? target(issue.duplicateOf) : null,
	};
}

export class GitHubIssueStatuses {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly read: (address: GitHubIssueAddress) => Promise<GitHubIssueStatusContext>,
		private readonly mutate: (input: GitHubIssueStatusMutation) => Promise<GitHubIssueStatusSnapshot>,
	) {}

	private async context(input: GitHubIssueAddress, login: string): Promise<GitHubIssueStatusContext | Failure> {
		if (!isValidGitHubIssueAddress(input)) return failure('invalid-input');
		if (!(await this.isCurrent())) return failure('no-connection');

		const { owner, repo, number, expectedNodeId } = input;
		const result = await this.read({ owner: owner, repo: repo, number: number });
		if (result.viewer.login.toLowerCase() !== login.toLowerCase() || !(await this.isCurrent())) {
			return failure('no-connection');
		}

		const { issue } = result;
		if (
			issue.repository.nameWithOwner.toLowerCase() !== `${owner}/${repo}`.toLowerCase() ||
			issue.number !== number ||
			(expectedNodeId !== undefined && issue.id !== expectedNodeId)
		) {
			return failure('not-found');
		}
		return result;
	}

	async list(input: GitHubIssueStatusesListOptions): Promise<GitHubIssueStatusesListResult> {
		const result = await this.context(input, input.expectedLogin);
		if ('ok' in result) return result;

		const { issue, statuses } = result;
		if (input.expectedRepositoryNodeId !== undefined && input.expectedRepositoryNodeId !== issue.repository.id) {
			return failure('not-found');
		}

		const available = !issue.repository.isArchived && issue.viewerCanSetStatus;
		return {
			ok: true,
			...target(issue),
			title: issue.title,
			...snapshot(issue),
			connectionProof: this.connectionProof,
			statuses: available
				? statuses
						.filter(
							item =>
								canTransition(issue, item) &&
								(item.category.key !== 'duplicate' || canMarkDuplicate(issue)),
						)
						.map(status)
				: [],
			viewerCanSetStatus: available,
		};
	}

	async resolve(input: GitHubIssueStatusResolveOptions): Promise<GitHubIssueStatusResult> {
		const { statusNodeId, duplicateTarget } = input;
		if (statusNodeId !== null && !validId(statusNodeId)) return failure('invalid-input');

		const source = await this.context(input, input.expectedLogin);
		if ('ok' in source) return source;

		const { issue, statuses } = source;
		if (input.expectedRepositoryNodeId !== undefined && input.expectedRepositoryNodeId !== issue.repository.id) {
			return failure('not-found');
		}
		if (issue.repository.isArchived || !(statusNodeId === null ? issue.viewerCanClose : issue.viewerCanSetStatus)) {
			return failure('forbidden');
		}

		const selected = statuses.find(item => item.id === statusNodeId);
		if (statusNodeId !== null && !selected) return failure('status-unavailable');
		if (selected && !canTransition(issue, selected)) return failure('forbidden');

		const duplicate = statusNodeId === null || selected?.category.key === 'duplicate';
		if (duplicate !== (duplicateTarget != null)) return failure('invalid-input');

		let destination: GitHubIssueStatusTarget | null = null;
		if (duplicateTarget != null) {
			if ((statusNodeId === null && issue.state !== 'OPEN') || !canMarkDuplicate(issue)) {
				return failure('invalid-input');
			}

			const other = await this.context(duplicateTarget, input.expectedLogin);
			if ('ok' in other) return other;
			if (other.viewer.id !== source.viewer.id) return failure('no-connection');
			if (other.issue.id === issue.id || other.issue.repository.isArchived) {
				return failure('invalid-input');
			}

			destination = target(other.issue);
		}
		return {
			ok: true,
			...target(issue),
			title: issue.title,
			...snapshot(issue),
			connectionProof: this.connectionProof,
			selected: selected ? status(selected) : null,
			duplicateTarget: destination,
		};
	}

	async write(input: GitHubIssueStatusWriteOptions): Promise<GitHubIssueStatusResult> {
		const { selected, duplicateTarget, expected } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedNodeId) ||
			!expected ||
			selected === undefined ||
			duplicateTarget === undefined
		) {
			return failure('invalid-input');
		}
		if (input.expectedConnectionProof !== this.connectionProof) return failure('no-connection');

		const before = await this.resolve({
			...input,
			statusNodeId: selected?.nodeId ?? null,
			duplicateTarget: duplicateTarget
				? { ...duplicateTarget, expectedNodeId: duplicateTarget.nodeId }
				: undefined,
		});
		if (!before.ok) return before;

		const { state: currentState, stateReason, current, duplicateOf } = before;
		if (
			!areEqual(expected, {
				state: currentState,
				stateReason: stateReason,
				current: current,
				duplicateOf: duplicateOf,
			}) ||
			!areEqual(before.selected, selected) ||
			!areEqual(before.duplicateTarget, duplicateTarget)
		) {
			return failure('not-found');
		}
		if (selected && current?.nodeId === selected.nodeId && !duplicateTarget) return before;
		if (!(await this.isCurrent())) return failure('no-connection');

		let mutation: GitHubIssueStatusMutation;
		if (selected) {
			mutation = {
				action: 'set',
				issueId: before.nodeId,
				statusId: selected.nodeId,
				...(duplicateTarget ? { duplicateIssueId: duplicateTarget.nodeId } : {}),
			};
		} else if (duplicateTarget) {
			mutation = {
				action: 'close',
				issueId: before.nodeId,
				stateReason: 'DUPLICATE',
				duplicateIssueId: duplicateTarget.nodeId,
			};
		} else {
			return failure('invalid-input');
		}
		const changed = await this.mutate(mutation);
		if (
			changed.id !== before.nodeId ||
			changed.repository.id !== before.repositoryNodeId ||
			changed.number !== before.number ||
			(selected && changed.status?.id !== selected.nodeId) ||
			(duplicateTarget &&
				(changed.state !== 'CLOSED' ||
					changed.stateReason !== 'DUPLICATE' ||
					!changed.duplicateOf ||
					!areEqual(target(changed.duplicateOf), duplicateTarget)))
		) {
			return { ok: false, reason: 'unknown' };
		}
		return { ...before, ...target(changed), title: changed.title, ...snapshot(changed) };
	}
}
