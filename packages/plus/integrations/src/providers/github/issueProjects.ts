import type {
	GitHub,
	GitHubProjectFieldValue,
	GitHubProjectItem,
	GitHubProjectItemField,
	GitHubProjectItemFieldMutation,
	GitHubProjectItemFields,
	GitHubProjectItemStatus,
	GitHubProjectItemStatusMutation,
	GitHubProjectMutation,
	GitHubProjectStatusOption,
	GitHubProjectV2,
} from '@gitkraken/provider-apis';
import type { GitHubIssueAddress, GitHubIssueProjectTarget } from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubIssueProjectFieldsResolveOptions,
	GitHubIssueProjectFieldsResult,
	GitHubIssueProjectFieldWriteOptions,
	GitHubIssueProjectItemFailure,
	GitHubIssueProjectItemTarget,
	GitHubIssueProjectResolveOptions,
	GitHubIssueProjectResult,
	GitHubIssueProjectsListOptions,
	GitHubIssueProjectsListResult,
	GitHubIssueProjectStatusResolveOptions,
	GitHubIssueProjectStatusResult,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
	GitHubIssueProjectWriteResult,
	GitHubProjectContentTarget,
	GitHubProjectTarget,
} from '../../models/githubIssueProject.js';
import { pinned, validId } from './issueSelection.js';

export type GitHubProjectApi = {
	listGitHubProjects: (input: { owner: string; after?: string }) => ReturnType<GitHub['listGitHubProjects']>;
	listGitHubIssueProjectItems: (input: {
		contentId: string;
		after?: string;
	}) => ReturnType<GitHub['listGitHubIssueProjectItems']>;
	readGitHubProjectItemFields: (input: { itemId: string }) => Promise<GitHubProjectItemFields>;
	mutateGitHubProjectItemField: (input: GitHubProjectItemFieldMutation) => Promise<{ itemId: string }>;
	readGitHubProjectItemStatus: (input: { itemId: string }) => ReturnType<GitHub['readGitHubProjectItemStatus']>;
	mutateGitHubProjectItemStatus: (input: GitHubProjectItemStatusMutation) => Promise<{ itemId: string }>;
	mutateGitHubProjectItem: (input: GitHubProjectMutation) => Promise<{ itemId: string }>;
};
type Failure = Extract<GitHubIssueProjectsListResult, { ok: false }>;
type Page<T> = {
	viewer: { id: string; login: string };
	hasProjectScope: boolean | undefined;
	nodes: T[];
	pageInfo: { hasNextPage: boolean; endCursor: string | null };
	totalCount: number;
	contentType?: GitHubProjectItemStatus['contentType'];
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

function validFieldValue(value: GitHubProjectFieldValue | null): boolean {
	if (value === null) return true;
	if (typeof value !== 'object' || Object.keys(value).length !== 2) return false;

	switch (value.type) {
		case 'text':
			return typeof value.text === 'string';
		case 'number':
			return Number.isFinite(value.number);
		case 'date':
			return (
				typeof value.date === 'string' &&
				/^\d{4}-\d{2}-\d{2}$/.test(value.date) &&
				Number.isFinite(Date.parse(value.date)) &&
				new Date(value.date).toISOString().slice(0, 10) === value.date
			);
		case 'iteration':
			return validId(value.iterationId);
		case 'singleSelect':
			return validId(value.optionId);
		case 'multiSelect':
			return (
				Array.isArray(value.optionIds) &&
				value.optionIds.length > 0 &&
				[...value.optionIds].every(validId) &&
				new Set(value.optionIds).size === value.optionIds.length
			);
		default:
			return false;
	}
}

function hasFieldOptions(field: GitHubProjectItemField, value: GitHubProjectFieldValue | null): boolean {
	switch (value?.type) {
		case 'iteration':
			return field.options?.some(o => o.id === value.iterationId) === true;
		case 'singleSelect':
			return field.options?.some(o => o.id === value.optionId) === true;
		case 'multiSelect': {
			const ids = new Set(field.options?.map(o => o.id));
			return value.optionIds.every(id => ids.has(id));
		}
		default:
			return true;
	}
}

function sameFieldValue(a: GitHubProjectFieldValue | null, b: GitHubProjectFieldValue | null): boolean {
	if (a === null || b === null) return a === b;

	switch (a.type) {
		case 'text':
			return b.type === a.type && a.text === b.text;
		case 'number':
			return b.type === a.type && a.number === b.number;
		case 'date':
			return b.type === a.type && a.date === b.date;
		case 'iteration':
			return b.type === a.type && a.iterationId === b.iterationId;
		case 'singleSelect':
			return b.type === a.type && a.optionId === b.optionId;
		case 'multiSelect': {
			if (b.type !== a.type || a.optionIds.length !== b.optionIds.length) return false;

			const ids = new Set(a.optionIds);
			return b.optionIds.every(id => ids.has(id));
		}
	}
}

function sameField(field: GitHubProjectItemField, expected: GitHubProjectItemField): boolean {
	const options = expected.options;
	return (
		field.name === expected.name &&
		field.type === expected.type &&
		field.editable === expected.editable &&
		sameFieldValue(field.current, expected.current) &&
		field.options?.length === options?.length &&
		(field.options === undefined ||
			(Array.isArray(options) && field.options.every((o, i) => sameOption(o, options[i]))))
	);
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

function contentNodeId(target: GitHubProjectContentTarget): string {
	return ('issue' in target ? target.issue : target.pullRequest).nodeId;
}

export class GitHubIssueProjects<
	Address extends GitHubIssueAddress = GitHubIssueAddress,
	Content extends GitHubProjectContentTarget = Extract<GitHubIssueProjectTarget, { ok: true }>,
> {
	constructor(
		private readonly proof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readTarget: (input: Address) => Promise<Content | Failure>,
		private readonly api: GitHubProjectApi,
	) {}

	private async pages<T extends { id: string }>(
		login: string,
		read: (after?: string) => Promise<Page<T>>,
		contentType?: GitHubProjectItemStatus['contentType'],
	) {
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
			if (page.totalCount !== first.totalCount || (contentType != null && page.contentType !== contentType)) {
				return failure('project-changed');
			}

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

	async list(input: GitHubIssueProjectsListOptions & Address): Promise<GitHubIssueProjectsListResult<Content>> {
		const result = await this.collect(input);
		if (!result.ok) return result;

		return Object.assign(result.target, { projects: result.projects });
	}

	private async collect(
		input: GitHubIssueProjectsListOptions & Address,
	): Promise<{ ok: true; target: GitHubProjectTarget<Content>; projects: GitHubProjectV2[] } | Failure> {
		if (!isValidGitHubIssueAddress(input) || (input.projectOwner !== undefined && !validId(input.projectOwner))) {
			return failure('invalid-input');
		}

		const target = await this.readTarget(input);
		if (!target.ok) return failure(target.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			target.repositoryNodeId !== input.expectedRepositoryNodeId
		) {
			return failure('not-found');
		}

		try {
			const contentId = contentNodeId(target);
			const items = await this.pages(
				input.expectedLogin,
				after => this.api.listGitHubIssueProjectItems({ contentId: contentId, after: after }),
				'issue' in target ? 'Issue' : 'PullRequest',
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
				ok: true,
				target: {
					...target,
					connectionProof: this.proof,
					viewerId: items.viewerId,
					hasProjectScope: items.hasProjectScope,
					memberships: items.nodes,
				},
				projects: projects,
			};
		} catch (ex) {
			return projectReadFailure(ex);
		}
	}

	async resolve(input: GitHubIssueProjectResolveOptions & Address): Promise<GitHubIssueProjectResult<Content>> {
		if (
			!validId(input.projectOwner) ||
			!validId(input.projectId) ||
			!['add', 'remove', 'archive', 'restore'].includes(input.action)
		) {
			return failure('invalid-input');
		}

		const result = await this.collect(input);
		if (!result.ok) return result;

		const { projects, target } = result;
		const project = projects.find(p => p.id === input.projectId);
		if (!project) return failure('project-unavailable');
		if (target.hasProjectScope === false) return failure('project-scope');
		if (!project.viewerCanUpdate || project.closed) return failure('forbidden');

		const item = target.memberships.find(m => m.project.id === project.id) ?? null;
		if (!item && (input.action === 'archive' || input.action === 'restore')) return failure('not-found');
		if (item && 'pullRequest' in target) {
			if (item.project.owner.id !== project.owner.id) return failure('project-changed');
			if (item.project.closed || !item.project.viewerCanUpdate) return failure('forbidden');
		}

		return Object.assign(target, { project: project, item: item, changed: false });
	}

	async write(input: GitHubIssueProjectWriteOptions & Address): Promise<GitHubIssueProjectWriteResult<Content>> {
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
				? { action: action, projectId: projectId, contentId: contentNodeId(before) }
				: { action: action, projectId: projectId, itemId: item!.id };
		let receipt: { itemId: string };
		try {
			receipt = await this.api.mutateGitHubProjectItem(mutation);
		} catch (ex) {
			if (missingProjectScope(ex, true)) return { ok: false, reason: 'project-scope' };

			throw ex;
		}
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolve(input).catch((ex: unknown) => {
			if ('pullRequest' in before) return undefined;

			throw ex;
		});
		if (
			!after?.ok ||
			after.viewerId !== before.viewerId ||
			after.project.owner.id !== before.project.owner.id ||
			!satisfied(action, after.item) ||
			(after.item && after.item.id !== receipt.itemId)
		) {
			return uncertain;
		}

		return { ...after, changed: true };
	}

	private async resolveItem<T extends GitHubProjectItemStatus | GitHubProjectItemFields>(
		input: GitHubIssueProjectFieldsResolveOptions & Address,
		read: (itemId: string) => Promise<T>,
	) {
		if (!validId(input.projectOwner) || !validId(input.projectId) || !validId(input.itemId)) {
			return failure('invalid-input');
		}

		const result = await this.collect(input);
		if (!result.ok) return result;

		const { projects, target } = result;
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

		const data = await read(member.id).catch(projectReadFailure);
		if ('ok' in data) return data;

		const { item } = data;
		if (
			data.viewer.id !== target.viewerId ||
			data.viewer.login.toLowerCase() !== input.expectedLogin.toLowerCase() ||
			data.hasProjectScope !== target.hasProjectScope
		) {
			return failure('no-connection');
		}
		if (
			item.id !== member.id ||
			item.project.id !== project.id ||
			item.project.owner.id !== project.owner.id ||
			data.contentId !== contentNodeId(target) ||
			data.contentType !== ('issue' in target ? 'Issue' : 'PullRequest') ||
			data.repositoryId !== target.repositoryNodeId ||
			item.isArchived !== member.isArchived
		) {
			return failure('project-changed');
		}
		if (input.forWrite && (item.project.closed || !item.project.viewerCanUpdate)) return failure('forbidden');

		return {
			ok: true as const,
			target: { ...target, project: item.project, item: item, changed: false },
			data: data,
		};
	}

	async resolveStatus(
		input: GitHubIssueProjectStatusResolveOptions & Address,
	): Promise<GitHubIssueProjectStatusResult<Content>> {
		const result = await this.resolveItem(input, itemId =>
			this.api.readGitHubProjectItemStatus({ itemId: itemId }),
		);
		if (!result.ok) return result;

		const { data, target } = result;
		if (data.field === null) return failure('unsupported');

		return Object.assign(target, { field: data.field, current: data.current });
	}

	async resolveFields(
		input: GitHubIssueProjectFieldsResolveOptions & Address,
	): Promise<GitHubIssueProjectFieldsResult<Content>> {
		const result = await this.resolveItem(input, itemId =>
			this.api.readGitHubProjectItemFields({ itemId: itemId }),
		);
		if (!result.ok) return result;

		const { data, target } = result;
		return Object.assign(target, { fields: data.fields });
	}

	async writeStatus(
		input: GitHubIssueProjectStatusWriteOptions & Address,
	): Promise<GitHubIssueProjectStatusResult<Content>> {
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

		return this.updateField(
			before,
			() =>
				this.api.mutateGitHubProjectItemStatus({
					projectId: before.project.id,
					itemId: before.item.id,
					fieldId: before.field.id,
					optionId: option?.id ?? null,
				}),
			() => this.resolveStatus(request),
			after => after.field.id === before.field.id && sameOption(after.current, option),
		);
	}

	async writeField(
		input: GitHubIssueProjectFieldWriteOptions & Address,
	): Promise<GitHubIssueProjectFieldsResult<Content>> {
		const { expectedField, value } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedNodeId) ||
			!validId(input.expectedViewerId) ||
			!validId(input.expectedProjectOwnerId) ||
			!validId(expectedField?.id) ||
			!validFieldValue(value) ||
			(value?.type === 'text' && !value.text.trim()) ||
			!validFieldValue(expectedField.current)
		) {
			return failure('invalid-input');
		}
		if (this.proof !== input.expectedConnectionProof) return failure('no-connection');

		const request = { ...input, forWrite: true };
		const before = await this.resolveFields(request);
		if (!before.ok) return before;

		const field = before.fields.find(f => f.id === expectedField.id);
		if (
			!field ||
			before.viewerId !== input.expectedViewerId ||
			before.project.owner.id !== input.expectedProjectOwnerId
		) {
			return failure('project-changed');
		}
		if (!field.editable || field.type === 'unsupported') return failure('unsupported');
		if (!sameField(field, expectedField)) return failure('project-changed');
		if (value !== null && value.type !== field.type) return failure('invalid-input');
		if (!hasFieldOptions(field, value)) return failure('project-changed');
		if (sameFieldValue(field.current, value)) return before;

		return this.updateField(
			before,
			() =>
				this.api.mutateGitHubProjectItemField({
					projectId: before.project.id,
					itemId: before.item.id,
					fieldId: field.id,
					value: value,
				}),
			() => this.resolveFields(request),
			after => after.fields.some(f => f.id === field.id && sameField(f, { ...field, current: value })),
		);
	}

	private async updateField<T extends GitHubIssueProjectItemTarget<Content>>(
		before: T,
		mutate: () => Promise<{ itemId: string }>,
		resolve: () => Promise<T | GitHubIssueProjectItemFailure>,
		confirmed: (after: T) => boolean,
	): Promise<T | GitHubIssueProjectItemFailure> {
		if (!(await this.isCurrent())) return failure('no-connection');

		const uncertain = { ok: false, reason: 'unknown' } as const;
		try {
			const receipt = await mutate();
			if (receipt.itemId !== before.item.id) return uncertain;
		} catch (ex) {
			if (missingProjectScope(ex, true)) return { ok: false, reason: 'project-scope' };

			throw ex;
		}
		if (!(await this.isCurrent())) return uncertain;

		const after = await resolve().catch(() => undefined);
		if (
			!after?.ok ||
			after.viewerId !== before.viewerId ||
			after.project.owner.id !== before.project.owner.id ||
			!confirmed(after)
		) {
			return uncertain;
		}

		return { ...after, changed: true };
	}
}
