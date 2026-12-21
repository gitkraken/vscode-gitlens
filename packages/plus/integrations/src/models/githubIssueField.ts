import type { GitHubIssueFieldDefinition, GitHubIssueFieldValue } from '@gitkraken/provider-apis/providers';
import type {
	GitHubIssueAddress,
	GitHubIssueDelete,
	GitHubIssueFieldTarget,
} from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

export type GitHubIssueFieldsListOptions = IssueRelationshipConnection &
	GitHubIssueAddress & { expectedLogin: string; domain?: string; expectedRepositoryNodeId?: string };
export type GitHubIssueFieldChange =
	| { action: 'clear' }
	| { action: 'set'; dataType: 'date'; value: string }
	| { action: 'set'; dataType: 'single_select'; optionId: number };
export type GitHubIssueFieldResolveOptions = GitHubIssueFieldsListOptions & {
	fieldId: number;
	change: GitHubIssueFieldChange;
};
export type GitHubIssueFieldWriteOptions = GitHubIssueFieldResolveOptions &
	GitHubIssueDelete & {
		expectedConnectionProof: string;
		expectedRepositoryNodeId: string;
		expectedOrganizationNodeId: string;
		expectedField: GitHubIssueFieldDefinition;
		expectedCurrent: GitHubIssueFieldValue | null;
	};
type Failure =
	| Extract<GitHubIssueFieldTarget, { ok: false }>
	| { ok: false; reason: 'field-unavailable' | 'catalog-unavailable'; mutationDispatched: false };
type Target = Extract<GitHubIssueFieldTarget, { ok: true }> & { connectionProof: string };
export type GitHubIssueFieldsListResult =
	| Failure
	| (Target & {
			fields: { field: GitHubIssueFieldDefinition; current: GitHubIssueFieldValue | null; editable: boolean }[];
	  });
export type GitHubIssueFieldResult =
	| Failure
	| (Target & {
			field: GitHubIssueFieldDefinition;
			current: GitHubIssueFieldValue | null;
			selected: GitHubIssueFieldValue | null;
	  });
