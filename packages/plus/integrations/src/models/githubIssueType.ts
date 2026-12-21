import type {
	GitHubIssueAddress,
	GitHubIssueDelete,
	GitHubIssueType,
	GitHubIssueTypeTarget,
	IssueWriteResult,
} from '@gitlens/git-github/api/issueWrites.js';
import type { IssueRelationshipConnection } from './issueRelationships.js';

type Scope = IssueRelationshipConnection &
	GitHubIssueAddress & { expectedLogin: string; domain?: string; expectedRepositoryNodeId?: string };
type Pinned = GitHubIssueDelete & { expectedConnectionProof: string; expectedRepositoryNodeId: string };
export type GitHubIssueTypesListOptions = Scope;
export type GitHubIssueTypeResolveOptions = Scope & { issueTypeNodeId: string | null };
export type GitHubIssueTypeWriteOptions = Scope &
	Pinned & {
		expectedOrganizationNodeId: string;
		issueType: GitHubIssueType | null;
		expectedCurrentNodeId: string | null;
	};
type Failure =
	| Extract<IssueWriteResult, { ok: false }>
	| { ok: false; reason: 'catalog-unavailable' | 'catalog-disabled' | 'type-unavailable'; mutationDispatched: false };
type Target = Extract<GitHubIssueTypeTarget, { ok: true }> & { connectionProof: string; organizationNodeId: string };
export type GitHubIssueTypesListResult = (Target & { types: GitHubIssueType[] }) | Failure;
export type GitHubIssueTypeResult = (Target & { selected: GitHubIssueType | null }) | Failure;
