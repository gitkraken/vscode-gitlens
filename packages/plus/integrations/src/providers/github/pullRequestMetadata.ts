import { hasPartialMutationError, issueWriteFailure } from '@gitlens/git-github/api/issueWrites.js';
import type { GitHubRepositoryLabels } from '@gitlens/git-github/api/issueWrites.js';
import type {
	PullRequestMetadata,
	PullRequestMetadataApi,
	PullRequestMetadataChange,
} from '@gitlens/git-github/api/pullRequestMetadata.js';
import { isValidTarget } from '@gitlens/git-github/api/pullRequestWrites.js';
import type { GitHubIssueAssignee, GitHubIssueAssigneeFailure } from '../../models/githubIssueAssignees.js';
import type {
	GitHubPullRequestMetadataOptions,
	GitHubPullRequestMetadataResult,
	GitHubPullRequestMetadataSelection,
	GitHubPullRequestMetadataWriteOptions,
	GitHubPullRequestMetadataWriteResult,
} from '../../models/githubPullRequestMetadata.js';
import type { GitHubIssueAssignees } from './issueAssignees.js';
import type { GitHubIssueLabels } from './issueLabels.js';
import { pinned, validId } from './issueSelection.js';

export type MetadataApi = {
	proof: string;
	current: () => Promise<boolean>;
	target: PullRequestMetadataApi;
	assignees: GitHubIssueAssignees;
	labels: GitHubIssueLabels;
	readLabels: (input: GitHubPullRequestMetadataOptions, ids: string[]) => Promise<GitHubRepositoryLabels>;
	milestones: (input: GitHubPullRequestMetadataOptions) => Promise<{ ids: string[]; nextCursor?: string }>;
};

function failure(reason: GitHubIssueAssigneeFailure['reason']): GitHubIssueAssigneeFailure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

function human(user: GitHubIssueAssignee): boolean {
	return !/^(?:copilot|copilot-swe-agent)$|\[bot\]$/i.test(user.login);
}

function validIds(ids: string[]): boolean {
	return Array.isArray(ids) && ids.length <= 100 && [...ids].every(validId) && new Set(ids).size === ids.length;
}

async function select(
	api: MetadataApi,
	input: GitHubPullRequestMetadataOptions,
	target: PullRequestMetadata,
	selection: Exclude<GitHubPullRequestMetadataSelection, { field: 'milestone' }>,
): Promise<PullRequestMetadataChange | null | GitHubIssueAssigneeFailure> {
	const { field, action } = selection;
	if ((field !== 'assignees' && field !== 'labels') || (action !== 'add' && action !== 'remove')) {
		return failure('invalid-input');
	}

	const current = new Set(target[field].map(item => item.nodeId));
	const effective = (item: { nodeId: string }) => current.has(item.nodeId) === (action === 'remove');
	if (field === 'assignees') {
		const users = await api.assignees.select({ ...input, action: action, logins: selection.logins }, target);
		if ('ok' in users) return users;
		if (!users.every(human) || users.some(user => target.otherAssigneeIds.includes(user.nodeId))) {
			return failure('not-assignable');
		}

		const assignees = users.filter(effective);
		if (action === 'add' && target.assignees.length + target.otherAssigneeIds.length + assignees.length > 10) {
			return failure('invalid-input');
		}
		return assignees.length ? { field: field, action: action, assignees: assignees } : null;
	}

	const ids = selection.labelNodeIds;
	if (!validIds(ids) || !ids.length) return failure('invalid-input');

	const result = await api.readLabels(input, ids);
	if (!result.ok) return failure(result.reason);
	if (
		result.repositoryNodeId !== target.repositoryNodeId ||
		result.labels.some(label => target.labels.some(l => l.nodeId === label.nodeId && l.name !== label.name))
	) {
		return failure('not-found');
	}

	const labels = result.labels.filter(effective);
	return labels.length ? { field: field, action: action, labels: labels } : null;
}

export async function resolveMetadata(
	api: MetadataApi,
	input: GitHubPullRequestMetadataOptions,
): Promise<GitHubPullRequestMetadataResult> {
	const { selection, catalog, cursor } = input;
	if (
		!isValidTarget(input) ||
		(cursor !== undefined && (!catalog || !validId(cursor) || !pinned(input))) ||
		(catalog !== undefined && (selection !== undefined || !['assignees', 'labels', 'milestones'].includes(catalog)))
	) {
		return failure('invalid-input');
	}

	const page = catalog === 'milestones' ? await api.milestones(input) : undefined;
	const milestoneId = selection?.field === 'milestone' ? selection.milestoneNodeId : null;
	const ids = page?.ids ?? (milestoneId === null ? [] : [milestoneId]);
	if (!validIds(ids)) return failure('invalid-input');
	if (!(await api.current())) return failure('no-connection');

	const target = await api.target.read(input, ids, selection?.field);
	if (!target.ok) return failure(target.reason);
	if (input.expectedRepositoryNodeId !== undefined && input.expectedRepositoryNodeId !== target.repositoryNodeId) {
		return failure('not-found');
	}
	if (!(await api.current())) return failure('no-connection');

	const { milestones, ...state } = target;
	const base = { ...state, connectionProof: api.proof, selected: null };
	if (catalog === 'assignees') {
		const users = await api.assignees.list({ ...input, expectedRepositoryNodeId: state.repositoryNodeId });
		if (!users.ok) return users;

		return { ...base, choices: { assignees: users.users.filter(human), nextCursor: users.nextCursor } };
	}
	if (catalog === 'labels') {
		const labels = await api.labels.list({ ...input, expectedRepositoryNodeId: state.repositoryNodeId });
		if (!labels.ok) return labels;

		return { ...base, choices: { labels: labels.labels, nextCursor: labels.nextCursor } };
	}
	if (page != null) return { ...base, choices: { milestones: milestones, nextCursor: page.nextCursor } };
	if (!selection) return base;
	if (selection.field === 'milestone') {
		if ((state.milestone?.nodeId ?? null) === milestoneId) return base;

		return {
			...base,
			selected: { field: 'milestone', previous: state.milestone, milestone: milestones[0] ?? null },
		};
	}

	const selected = await select(api, input, state, selection);
	if (selected && 'ok' in selected) return selected;

	return { ...base, selected: selected };
}

function selectionFor(change: PullRequestMetadataChange): GitHubPullRequestMetadataSelection | undefined {
	switch (change?.field) {
		case 'assignees':
			if (!Array.isArray(change.assignees) || [...change.assignees].some(item => !validId(item?.nodeId))) {
				return undefined;
			}

			return { field: 'assignees', action: change.action, logins: change.assignees.map(user => user.login) };
		case 'labels':
			if (!Array.isArray(change.labels) || [...change.labels].some(item => !validId(item?.name))) {
				return undefined;
			}

			return { field: 'labels', action: change.action, labelNodeIds: change.labels.map(label => label.nodeId) };
		case 'milestone':
			if (change.previous === undefined || change.milestone === undefined) return undefined;

			return { field: 'milestone', milestoneNodeId: change.milestone === null ? null : change.milestone.nodeId };
		default:
			return undefined;
	}
}

function matches(
	before: PullRequestMetadata,
	after: PullRequestMetadata,
	change: PullRequestMetadataChange,
	allowAdditions: boolean,
): boolean {
	if (change.field === 'milestone') return sameMilestone(after.milestone, change.milestone);
	if (
		change.field === 'assignees' &&
		((!allowAdditions && before.otherAssigneeIds.length !== after.otherAssigneeIds.length) ||
			before.otherAssigneeIds.some(id => !after.otherAssigneeIds.includes(id)))
	) {
		return false;
	}

	const expected = new Map<string, string>();
	const name = (item: GitHubIssueAssignee | { name: string }) => ('login' in item ? item.login : item.name);
	for (const item of before[change.field]) {
		expected.set(item.nodeId, name(item));
	}
	const changed = change.field === 'labels' ? change.labels : change.assignees;
	for (const item of changed) {
		if (change.action === 'add') {
			expected.set(item.nodeId, name(item));
		} else {
			expected.delete(item.nodeId);
		}
	}
	const actual = after[change.field];
	if (!allowAdditions) {
		return actual.length === expected.size && actual.every(item => expected.get(item.nodeId) === name(item));
	}

	const observed = new Map(actual.map(item => [item.nodeId, name(item)]));
	if (change.action === 'remove' && changed.some(item => observed.has(item.nodeId))) return false;

	for (const [id, value] of expected) {
		if (observed.get(id) !== value) return false;
	}
	return true;
}

function sameMilestone(a: PullRequestMetadata['milestone'], b: PullRequestMetadata['milestone']): boolean {
	return a === null || b === null ? a === b : a.nodeId === b.nodeId && a.number === b.number && a.title === b.title;
}

function sameChange(a: PullRequestMetadataChange, b: PullRequestMetadataChange): boolean {
	if (a.field === 'milestone') {
		return (
			b.field === 'milestone' && sameMilestone(a.previous, b.previous) && sameMilestone(a.milestone, b.milestone)
		);
	}
	if (b.field === 'milestone' || a.action !== b.action) return false;
	if (a.field === 'labels') {
		return (
			b.field === 'labels' &&
			a.labels.length === b.labels.length &&
			a.labels.every((item, i) => item.nodeId === b.labels[i].nodeId && item.name === b.labels[i].name)
		);
	}

	return (
		b.field === 'assignees' &&
		a.assignees.length === b.assignees.length &&
		a.assignees.every((item, i) => item.nodeId === b.assignees[i].nodeId && item.login === b.assignees[i].login)
	);
}

export async function writeMetadata(
	api: MetadataApi,
	input: GitHubPullRequestMetadataWriteOptions,
): Promise<GitHubPullRequestMetadataWriteResult> {
	if (!pinned(input)) return failure('invalid-input');

	const selection = selectionFor(input.change);
	if (!selection) return failure('invalid-input');

	const before = await resolveMetadata(api, { ...input, selection: selection });
	if (!before.ok) return before;
	if (!before.selected || !sameChange(before.selected, input.change)) return failure('not-found');
	if (!(await api.current())) return failure('no-connection');

	let lostReply = false;
	try {
		await api.target.write(before.pullRequest.nodeId, before.selected);
	} catch (ex) {
		if (!hasPartialMutationError(ex) && issueWriteFailure(ex).reason !== 'unknown') throw ex;

		lostReply = true;
	}

	const uncertain = { ok: false, reason: 'unknown' } as const;
	if (!(await api.current())) return uncertain;

	const after = await api.target.read(input, []).catch(() => undefined);
	if (!after?.ok || after.repositoryNodeId !== before.repositoryNodeId) return uncertain;

	const { ok, milestones: _milestones, ...observed } = after;
	if (lostReply || !matches(before, observed, before.selected, input.installationOrigin != null)) {
		return { ...uncertain, observed: observed };
	}

	return { ok: ok, ...observed, connectionProof: api.proof, selected: before.selected };
}
