import type {
	GitHubIssueFieldDefinition,
	GitHubIssueFieldEntry,
	GitHubIssueFieldValue,
	GitHubIssueFieldTarget as RestTarget,
} from '@gitkraken/provider-apis';
import type { GitHubIssueAddress, GitHubIssueFieldTarget } from '@gitlens/git-github/api/issueWrites.js';
import { isValidGitHubIssueAddress } from '@gitlens/git-github/api/issueWrites.js';
import { areEqual } from '@gitlens/utils/object.js';
import type {
	GitHubIssueFieldResolveOptions,
	GitHubIssueFieldResult,
	GitHubIssueFieldsListOptions,
	GitHubIssueFieldsListResult,
	GitHubIssueFieldWriteOptions,
} from '../../models/githubIssueField.js';
import { pinned, validId } from './issueSelection.js';

export type GitHubIssueFieldApi = {
	definitions(owner: string): Promise<GitHubIssueFieldDefinition[]>;
	values(target: RestTarget): Promise<GitHubIssueFieldEntry[]>;
	write(target: RestTarget, field: GitHubIssueFieldDefinition, value: GitHubIssueFieldValue | null): Promise<void>;
};

type Failure = Extract<GitHubIssueFieldResult, { ok: false }>;
function failure(reason: Failure['reason']): Failure {
	return { ok: false, reason: reason, mutationDispatched: false };
}
function address(input: GitHubIssueAddress): RestTarget {
	return { owner: input.owner, repo: input.repo, issueNumber: input.number };
}

function matches(field: GitHubIssueFieldDefinition, value: GitHubIssueFieldValue): boolean {
	if (field.dataType !== value.dataType) return false;

	const selected =
		value.dataType === 'single_select' ? [value.option] : value.dataType === 'multi_select' ? value.options : [];
	return selected.every(option => field.options.some(candidate => areEqual(candidate, option)));
}

export class GitHubIssueFields {
	constructor(
		private readonly connectionProof: string,
		private readonly isCurrent: () => Promise<boolean>,
		private readonly readIssue: (input: GitHubIssueAddress) => Promise<GitHubIssueFieldTarget>,
		private readonly api: GitHubIssueFieldApi,
	) {}

	async list(input: GitHubIssueFieldsListOptions): Promise<GitHubIssueFieldsListResult> {
		if (!isValidGitHubIssueAddress(input)) return failure('invalid-input');

		const target = await this.readIssue(input);
		if (!target.ok) return failure(target.reason);
		if (
			input.expectedRepositoryNodeId !== undefined &&
			input.expectedRepositoryNodeId !== target.repositoryNodeId
		) {
			return failure('not-found');
		}
		if (!(await this.isCurrent())) return failure('no-connection');

		const definitions = await this.api.definitions(input.owner);
		if (!definitions.length) return failure('catalog-unavailable');
		if (new Set(definitions.map(field => field.nodeId)).size !== definitions.length) {
			return failure('field-unavailable');
		}
		if (!(await this.isCurrent())) return failure('no-connection');

		const entries = await this.api.values(address(input));
		const fields = definitions.map(field => {
			const current = entries.find(entry => entry.fieldId === field.id)?.value ?? null;
			return {
				field: field,
				current: current,
				editable:
					target.canWrite &&
					['all', 'restricted', 'organization_members_only'].includes(field.visibility) &&
					(field.dataType === 'date' || (field.dataType === 'single_select' && field.options.length > 0)),
			};
		});
		if (
			entries.some(
				entry =>
					!definitions.some(
						field => field.id === entry.fieldId && field.name === entry.name && matches(field, entry.value),
					),
			)
		) {
			return failure('field-unavailable');
		}

		return { ...target, connectionProof: this.connectionProof, fields: fields };
	}

	async resolve(input: GitHubIssueFieldResolveOptions): Promise<GitHubIssueFieldResult> {
		const { change, fieldId } = input;
		if (!Number.isSafeInteger(fieldId) || fieldId <= 0 || !change) return failure('invalid-input');

		const result = await this.list(input);
		if (!result.ok) return result;
		if (!result.canWrite) return failure('forbidden');

		const { fields, ...target } = result;
		const row = fields.find(item => item.field.id === fieldId);
		if (!row?.editable) return failure('field-unavailable');

		const { field, current } = row;
		let selected: GitHubIssueFieldValue | null;
		if (change.action === 'clear') {
			selected = null;
		} else if (change.action === 'set' && change.dataType === field.dataType) {
			if (change.dataType === 'single_select') {
				const option = field.options.find(item => item.id === change.optionId);
				if (
					!option ||
					field.options.filter(item => item.name.toLowerCase() === option.name.toLowerCase()).length !== 1
				) {
					return failure('field-unavailable');
				}

				selected = { dataType: 'single_select', option: option };
			} else if (
				change.dataType === 'date' &&
				typeof change.value === 'string' &&
				/^\d{4}-\d{2}-\d{2}$/.test(change.value) &&
				Number.isFinite(Date.parse(change.value)) &&
				new Date(change.value).toISOString().slice(0, 10) === change.value
			) {
				selected = { dataType: 'date', value: change.value };
			} else {
				return failure('invalid-input');
			}
		} else {
			return failure('invalid-input');
		}

		return { ...target, field: field, current: current, selected: selected };
	}

	async write(input: GitHubIssueFieldWriteOptions): Promise<GitHubIssueFieldResult> {
		if (
			!pinned(input) ||
			!validId(input.expectedOrganizationNodeId) ||
			!validId(input.expectedNodeId) ||
			input.expectedCurrent === undefined ||
			!input.expectedField
		) {
			return failure('invalid-input');
		}
		if (input.expectedConnectionProof !== this.connectionProof) return failure('no-connection');

		const before = await this.resolve(input);
		if (!before.ok) return before;
		if (
			before.organizationNodeId !== input.expectedOrganizationNodeId ||
			!areEqual(before.field, input.expectedField)
		) {
			return failure('not-found');
		}
		if (areEqual(before.current, before.selected)) return before;
		if (!areEqual(before.current, input.expectedCurrent)) return failure('not-found');
		if (!(await this.isCurrent())) return failure('no-connection');

		await this.api.write(address(input), before.field, before.selected);
		const uncertain = { ok: false, reason: 'unknown' } as const;
		if (!(await this.isCurrent())) return uncertain;

		const after = await this.resolve(input);
		if (
			!after.ok ||
			after.organizationNodeId !== before.organizationNodeId ||
			!areEqual(after.field, before.field) ||
			!areEqual(after.current, before.selected)
		) {
			return uncertain;
		}

		return after;
	}
}
