import type { GitHubIssueTypeCatalog } from '@gitkraken/provider-apis';
import type { GitHubIssueAddress, GitHubIssueTypeTarget } from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import type {
	GitHubIssueTypeResolveOptions,
	GitHubIssueTypeResult,
	GitHubIssueTypesListOptions,
	GitHubIssueTypesListResult,
	GitHubIssueTypeWriteOptions,
} from '../../models/githubIssueType.js';
import { pinned, validId } from './issueSelection.js';

type Failure = Extract<GitHubIssueTypeResult, { ok: false }>;
function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

export class GitHubIssueTypes {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (
			input: GitHubIssueAddress,
			checkPermission: boolean,
		) => Promise<GitHubIssueTypeTarget>,
		private readonly readCatalog: (repositoryNodeId: string) => Promise<GitHubIssueTypeCatalog>,
		private readonly dispatch: (issueId: string, typeId: string | null) => Promise<void>,
	) {}

	async list(input: GitHubIssueTypesListOptions, checkPermission = false): Promise<GitHubIssueTypesListResult> {
		if (!isValidGitHubIssueAddress(input)) return failure('invalid-input');

		const result = await this.readIssue(input, checkPermission);
		if (!result.ok) return failure(result.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			input.expectedRepositoryNodeId !== result.repositoryNodeId
		) {
			return failure('not-found');
		}
		if (!(await this.isCurrent())) return failure('no-connection');

		const catalog = await this.readCatalog(result.repositoryNodeId);
		if (catalog.status !== 'available') {
			return failure(catalog.status === 'disabled' ? 'catalog-disabled' : 'catalog-unavailable');
		}

		const types = catalog.types.map(type => ({ nodeId: type.id, name: type.name }));
		if (new Set(types.map(type => type.nodeId)).size !== types.length) return failure('unknown');

		return {
			...result,
			connectionProof: this.connectionProof,
			organizationNodeId: catalog.organizationId,
			types: types,
		};
	}

	async resolve(input: GitHubIssueTypeResolveOptions): Promise<GitHubIssueTypeResult> {
		const id = input.issueTypeNodeId;
		if (id !== null && !validId(id)) return failure('invalid-input');

		const result = await this.list(input, true);
		if (!result.ok) return result;

		const { types, ...target } = result;
		const selected = types.find(type => type.nodeId === id);
		if (id !== null && !selected) return failure('type-unavailable');

		return { ...target, selected: selected ?? null };
	}

	async write(input: GitHubIssueTypeWriteOptions): Promise<GitHubIssueTypeResult> {
		const { issueType, expectedCurrentNodeId } = input;
		if (
			!pinned(input) ||
			!validId(input.expectedOrganizationNodeId) ||
			!validId(input.expectedNodeId) ||
			(expectedCurrentNodeId !== null && !validId(expectedCurrentNodeId)) ||
			(issueType !== null &&
				(!validId(issueType?.nodeId) || typeof issueType.name !== 'string' || !issueType.name.trim()))
		) {
			return failure('invalid-input');
		}

		const id = issueType?.nodeId ?? null;
		const before = await this.resolve({ ...input, issueTypeNodeId: id });
		if (!before.ok) return before;
		if (
			before.organizationNodeId !== input.expectedOrganizationNodeId ||
			before.selected?.name !== issueType?.name
		) {
			return failure('not-found');
		}

		const current = before.current?.nodeId ?? null;
		if (current === id) return before;
		if (current !== expectedCurrentNodeId) return failure('not-found');
		if (!(await this.isCurrent())) return failure('no-connection');

		await this.dispatch(before.issue.nodeId, id);
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.readIssue(input, false).catch(() => undefined);
		if (
			!after?.ok ||
			after.repositoryNodeId !== before.repositoryNodeId ||
			(after.current?.nodeId ?? null) !== id
		) {
			return uncertain;
		}

		return { ...before, ...after, selected: after.current };
	}
}
