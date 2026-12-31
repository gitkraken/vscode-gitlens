import type { GitHubPullRequestProjectTarget } from '@gitlens/git-github/api/pullRequestProjects.js';
import type { GitHubPullRequestWriteTarget } from '@gitlens/git-github/api/pullRequestWrites.js';
import type {
	GitHubIssueProjectFieldsResolveOptions,
	GitHubIssueProjectFieldsResult,
	GitHubIssueProjectFieldWriteOptions,
	GitHubIssueProjectResolveOptions,
	GitHubIssueProjectResult,
	GitHubIssueProjectsListOptions,
	GitHubIssueProjectsListResult,
	GitHubIssueProjectStatusResolveOptions,
	GitHubIssueProjectStatusResult,
	GitHubIssueProjectStatusWriteOptions,
	GitHubIssueProjectWriteOptions,
	GitHubIssueProjectWriteResult,
} from './githubIssueProject.js';

type Target = Extract<GitHubPullRequestProjectTarget, { ok: true }>;

export type GitHubPullRequestProjectsListOptions = GitHubIssueProjectsListOptions & GitHubPullRequestWriteTarget;
export type GitHubPullRequestProjectResolveOptions = GitHubIssueProjectResolveOptions & GitHubPullRequestWriteTarget;
export type GitHubPullRequestProjectWriteOptions = GitHubIssueProjectWriteOptions;
export type GitHubPullRequestProjectStatusResolveOptions = GitHubIssueProjectStatusResolveOptions &
	GitHubPullRequestWriteTarget;
export type GitHubPullRequestProjectStatusWriteOptions = GitHubIssueProjectStatusWriteOptions;
export type GitHubPullRequestProjectFieldsResolveOptions = GitHubIssueProjectFieldsResolveOptions &
	GitHubPullRequestWriteTarget;
export type GitHubPullRequestProjectFieldWriteOptions = GitHubIssueProjectFieldWriteOptions;

export type GitHubPullRequestProjectsListResult = GitHubIssueProjectsListResult<Target>;
export type GitHubPullRequestProjectResult = GitHubIssueProjectResult<Target>;
export type GitHubPullRequestProjectWriteResult = GitHubIssueProjectWriteResult<Target>;
export type GitHubPullRequestProjectStatusResult = GitHubIssueProjectStatusResult<Target>;
export type GitHubPullRequestProjectFieldsResult = GitHubIssueProjectFieldsResult<Target>;
