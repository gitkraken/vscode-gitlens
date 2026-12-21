import type {
	GitHub,
	GitHubProjectItem,
	GitHubProjectItemStatusMutation,
	GitHubProjectMutation,
	GitHubProjectStatusOption,
	GitHubProjectV2,
} from '@gitkraken/provider-apis';
import type { GitHubIssueAddress, GitHubIssueProjectTarget } from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubIssueProjectResolveOptions,
	GitHubIssueProjectResult,
	GitHubIssueProjectsListOptions,
	GitHubIssueProjectsListResult,
	GitHubIssueProjectStatusResolveOptions,
	GitHubIssueProjectStatusResult,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
} from '../../models/githubIssueProject.js';
import { pinned, validId } from './issueSelection.js';

export type GitHubProjectApi = {
	listGitHubProjects: (input: { owner: string; after?: string }) => ReturnType<GitHub['listGitHubProjects']>;
	listGitHubIssueProjectItems: (input: {
		contentId: string;
		after?: string;
	}) => ReturnType<GitHub['listGitHubIssueProjectItems']>;
	readGitHubProjectItemStatus: (input: { itemId: string }) => ReturnType<GitHub['readGitHubProjectItemStatus']>;
	mutateGitHubProjectItemStatus: (input: GitHubProjectItemStatusMutation) => Promise<{ itemId: string }>;
	mutateGitHubProjectItem: (input: GitHubProjectMutation) => Promise<{ itemId: string }>;
};
type Failure = Extract<GitHubIssueProjectResult, { ok: false }>;
type Page<T> = {
	viewer: { id: string; login: string };
	hasProjectScope: boolean | undefined;
	nodes: T[];
	pageInfo: { hasNextPage: boolean; endCursor: string | null };
	totalCount: number;
};
function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

function missingProjectScope(ex: unknown, dispatched = false): boolean {
	const errors = (ex as { graphQLErrors?: { type?: string; path?: unknown[] }[] } | null)?.graphQLErrors;
	if (!Array.isArray(errors) || (dispatched && errors.some(e => (e?.path?.length ?? 0) > 1))) return false;

	return errors.some(e => e?.type === 'INSUFFICIENT_SCOPES');
}

function projectReadFailure(ex: unknown): Failure {
	if (missingProjectScope(ex)) return failure('project-scope');

	throw ex;
}

function validOption(option: GitHubProjectStatusOption | null): boolean {
	return option === null || (validId(option?.id) && typeof option.name === 'string' && option.name.trim().length > 0);
}

function sameOption(a: GitHubProjectStatusOption | null, b: GitHubProjectStatusOption | null): boolean {
	return a?.id === b?.id && a?.name === b?.name;
}

function satisfied(action: GitHubIssueProjectResolveOptions['action'], item: GitHubProjectItem | null): boolean {
	switch (action) {
		case 'add':
			return item !== null;
		case 'remove':
			return item === null;
		case 'restore':
			return item?.isArchived === false;
		case 'archive':
			return item?.isArchived === true;
	}
}

export class GitHubIssueProjects {
	constructor(
		private readonly proof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (input: GitHubIssueAddress) => Promise<GitHubIssueProjectTarget>,
		private readonly api: GitHubProjectApi,
	) {}

	private async pages<T extends { id: string }>(login: string, read: (after?: string) => Promise<Page<T>>) {
		const nodes: T[] = [];
		const cursors = new Set<string>();
		let after: string | undefined;
		let first: Page<T> | undefined;
		for (;;) {
			if (!(await this.isCurrent())) return failure('no-connection');

			const page = await read(after);
			first ??= page;
			if (
				page.viewer.login.toLowerCase() !== login.toLowerCase() ||
				page.viewer.id !== first.viewer.id ||
				page.hasProjectScope !== first.hasProjectScope
			) {
				return failure('no-connection');
			}
			if (page.totalCount !== first.totalCount) return failure('project-changed');

			nodes.push(...page.nodes);
			if (!page.pageInfo.hasNextPage) break;

			const cursor = page.pageInfo.endCursor;
			if (!cursor || cursors.has(cursor) || nodes.length >= first.totalCount) return failure('unknown');

			cursors.add(cursor);
			after = cursor;
		}
		if (nodes.length !== first.totalCount || new Set(nodes.map(n => n.id)).size !== nodes.length) {
			return failure('project-changed');
		}

		return { ok: true as const, nodes: nodes, viewerId: first.viewer.id, hasProjectScope: first.hasProjectScope };
	}

	async list(input: GitHubIssueProjectsListOptions): Promise<GitHubIssueProjectsListResult> {
		if (!isValidGitHubIssueAddress(input) || (input.projectOwner !== undefined && !validId(input.projectOwner))) {
			return failure('invalid-input');
		}

		const target = await this.readIssue(input);
		if (!target.ok) return failure(target.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			target.repositoryNodeId !== input.expectedRepositoryNodeId
		) {
			return failure('not-found');
		}

		try {
			const items = await this.pages(input.expectedLogin, after =>
				this.api.listGitHubIssueProjectItems({ contentId: target.issue.nodeId, after: after }),
			);
			if (!items.ok) return items;
			if (new Set(items.nodes.map(n => n.project.id)).size !== items.nodes.length) {
				return failure('project-changed');
			}

			const owner = input.projectOwner;
			let projects: GitHubProjectV2[] = [];
			if (owner !== undefined) {
				const catalog = await this.pages(input.expectedLogin, after =>
					this.api.listGitHubProjects({ owner: owner, after: after }),
				);
				if (!catalog.ok) return catalog;
				if (catalog.viewerId !== items.viewerId || catalog.hasProjectScope !== items.hasProjectScope) {
					return failure('no-connection');
				}

				projects = catalog.nodes;
			}
			return {
				...target,
				connectionProof: this.proof,
				viewerId: items.viewerId,
				hasProjectScope: items.hasProjectScope,
				memberships: items.nodes,
				projects: projects,
			};
		} catch (ex) {
			return projectReadFailure(ex);
		}
	}

	async resolve(input: GitHubIssueProjectResolveOptions): Promise<GitHubIssueProjectResult> {
		if (
			!validId(input.projectOwner) ||
			!validId(input.projectId) ||
			!['add', 'remove', 'archive', 'restore'].includes(input.action)
		) {
			return failure('invalid-input');
		}

		const result = await this.list(input);
		if (!result.ok) return result;

		const { projects, ...target } = result;
		const project = projects.find(p => p.id === input.projectId);
		if (!project) return failure('project-unavailable');
		if (target.hasProjectScope === false) return failure('project-scope');
		if (!project.viewerCanUpdate || project.closed) return failure('forbidden');

		const item = target.memberships.find(m => m.project.id === project.id) ?? null;
		if (!item && (input.action === 'archive' || input.action === 'restore')) return failure('not-found');

		return { ...target, project: project, item: item, changed: false };
	}

	async write(input: GitHubIssueProjectWriteOptions): Promise<GitHubIssueProjectResult> {
		const { expectedItem, action, projectId } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedNodeId) ||
			!validId(input.expectedViewerId) ||
			!validId(input.expectedProjectOwnerId) ||
			(expectedItem !== null && (!validId(expectedItem?.id) || typeof expectedItem.isArchived !== 'boolean')) ||
			(action === 'add' ? expectedItem !== null : expectedItem === null)
		) {
			return failure('invalid-input');
		}
		if (this.proof !== input.expectedConnectionProof) return failure('no-connection');

		const before = await this.resolve(input);
		if (!before.ok) return before;
		if (before.viewerId !== input.expectedViewerId || before.project.owner.id !== input.expectedProjectOwnerId) {
			return failure('project-changed');
		}

		const { item } = before;
		if (item && expectedItem && item.id !== expectedItem.id) return failure('project-changed');
		if (satisfied(action, item)) return before;
		if (item?.isArchived !== expectedItem?.isArchived) return failure('project-changed');
		if (!(await this.isCurrent())) return failure('no-connection');

		const mutation: GitHubProjectMutation =
			action === 'add'
				? { action: action, projectId: projectId, contentId: before.issue.nodeId }
				: { action: action, projectId: projectId, itemId: item!.id };
		const receipt = await this.api.mutateGitHubProjectItem(mutation);
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolve(input);
		if (
			!after.ok ||
			after.viewerId !== before.viewerId ||
			after.project.owner.id !== before.project.owner.id ||
			!satisfied(action, after.item) ||
			(after.item && after.item.id !== receipt.itemId)
		) {
			return uncertain;
		}

		return { ...after, changed: true };
	}

	async resolveStatus(input: GitHubIssueProjectStatusResolveOptions): Promise<GitHubIssueProjectStatusResult> {
		if (!validId(input.projectOwner) || !validId(input.projectId) || !validId(input.itemId)) {
			return failure('invalid-input');
		}

		const result = await this.list(input);
		if (!result.ok) return result;

		const { projects, ...target } = result;
		const project = projects.find(p => p.id === input.projectId);
		const member = target.memberships.find(m => m.project.id === input.projectId);
		if (!project || !member) return failure('project-unavailable');
		if (member.id !== input.itemId || member.project.owner.id !== project.owner.id) {
			return failure('project-changed');
		}
		if (input.forWrite && target.hasProjectScope === false) return failure('project-scope');
		if (
			input.forWrite &&
			(member.isArchived ||
				project.closed ||
				!project.viewerCanUpdate ||
				member.project.closed ||
				!member.project.viewerCanUpdate)
		) {
			return failure('forbidden');
		}

		if (!(await this.isCurrent())) return failure('no-connection');

		const status = await this.api.readGitHubProjectItemStatus({ itemId: member.id }).catch(projectReadFailure);
		if ('ok' in status) return status;

		const { item, field, current } = status;
		if (
			status.viewer.id !== target.viewerId ||
			status.viewer.login.toLowerCase() !== input.expectedLogin.toLowerCase() ||
			status.hasProjectScope !== target.hasProjectScope
		) {
			return failure('no-connection');
		}
		if (
			item.id !== member.id ||
			item.project.id !== project.id ||
			item.project.owner.id !== project.owner.id ||
			status.contentId !== target.issue.nodeId ||
			status.repositoryId !== target.repositoryNodeId ||
			item.isArchived !== member.isArchived
		) {
			return failure('project-changed');
		}
		if (input.forWrite && (item.project.closed || !item.project.viewerCanUpdate)) return failure('forbidden');
		if (field === null) return failure('unsupported');

		return { ...target, project: item.project, item: item, field: field, current: current, changed: false };
	}

	async writeStatus(input: GitHubIssueProjectStatusWriteOptions): Promise<GitHubIssueProjectStatusResult> {
		const { option, expectedCurrent } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedNodeId) ||
			!validId(input.expectedViewerId) ||
			!validId(input.expectedProjectOwnerId) ||
			!validId(input.expectedFieldId) ||
			!validOption(option) ||
			!validOption(expectedCurrent)
		) {
			return failure('invalid-input');
		}
		if (this.proof !== input.expectedConnectionProof) return failure('no-connection');

		const request = { ...input, forWrite: true };
		const before = await this.resolveStatus(request);
		if (!before.ok) return before;
		if (
			before.viewerId !== input.expectedViewerId ||
			before.project.owner.id !== input.expectedProjectOwnerId ||
			before.field.id !== input.expectedFieldId ||
			!sameOption(before.current, expectedCurrent) ||
			(option !== null && !before.field.options.some(o => sameOption(o, option)))
		) {
			return failure('project-changed');
		}
		if (sameOption(before.current, option)) return before;
		if (!(await this.isCurrent())) return failure('no-connection');

		const uncertain = { ok: false, reason: 'unknown' } as const;
		try {
			const receipt = await this.api.mutateGitHubProjectItemStatus({
				projectId: before.project.id,
				itemId: before.item.id,
				fieldId: before.field.id,
				optionId: option?.id ?? null,
			});
			if (receipt.itemId !== before.item.id) return uncertain;
		} catch (ex) {
			if (missingProjectScope(ex, true)) return { ok: false, reason: 'project-scope' };

			throw ex;
		}
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolveStatus(request).catch(() => undefined);
		if (
			!after?.ok ||
			after.viewerId !== before.viewerId ||
			after.project.owner.id !== before.project.owner.id ||
			after.field.id !== before.field.id ||
			!sameOption(after.current, option)
		) {
			return uncertain;
		}

		return { ...after, changed: true };
	}
}
