import type { GitCloudHostIntegrationId, GitSelfManagedHostIntegrationId } from '../constants.js';
import type { IssueTrackerWriteFailure } from './issueTrackerWrites.js';

export const gitLabIssueWriteBaseUrl = 'https://gitlab.com';

export function isGitLabDecimalId(value: unknown): boolean {
	return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

type GitLabIssueInstallation =
	| { providerId: GitCloudHostIntegrationId.GitLab; baseUrl: typeof gitLabIssueWriteBaseUrl }
	| { providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted; baseUrl: string };

export type GitLabIssueWriteScope = GitLabIssueInstallation & {
	connectionId: string;
	expectedAccountId?: string;
};

export type GitLabIssueCreateOptions = GitLabIssueWriteScope & { project: string };
export type GitLabIssueWriteAddress = GitLabIssueCreateOptions & { iid: string; expectedIssueId?: string };
export type GitLabIssueWriteTargetOptions = GitLabIssueWriteAddress & { intent?: 'delete' };

type GitLabIssueMutationScope = GitLabIssueWriteScope & {
	projectId: string;
	expectedProjectPath?: string;
	expectedAccountId: string;
};
export type GitLabIssueDeleteOptions = GitLabIssueMutationScope & { iid: string; expectedIssueId: string };
export type GitLabIssueWriteOptions =
	| (GitLabIssueMutationScope & { action: 'create'; title: string; description?: string })
	| (GitLabIssueDeleteOptions & { action: 'edit'; title?: string; description?: string })
	| (GitLabIssueDeleteOptions & { action: 'close' | 'reopen' });

export type GitLabIssueWriteFailure = Omit<IssueTrackerWriteFailure, 'reason'> & {
	reason: IssueTrackerWriteFailure['reason'] | 'provider-policy';
};

export type GitLabIssueWriteCapability =
	| { allowed: true }
	| {
			allowed: false;
			reason: Extract<
				GitLabIssueWriteFailure['reason'],
				| 'forbidden'
				| 'conflict'
				| 'insufficient-scope'
				| 'provider-policy'
				| 'unsupported'
				| 'transition-unavailable'
				| 'rate-limit'
				| 'unknown'
			>;
	  };

export type GitLabIssueWriteField = { id: 'title' | 'description'; required: boolean };
export type GitLabIssueReceipt = {
	id: string;
	iid: string;
	url: string;
	title: string;
	description: string;
	state: 'opened' | 'closed';
};

export type GitLabIssueWriteContext = GitLabIssueInstallation & {
	connectionId: string;
	accountId: string;
	project: { id: string; fullPath: string; url: string };
};

type GitLabIssueWriteSuccess = GitLabIssueWriteContext & { ok: true; issue: GitLabIssueReceipt };

export type GitLabIssueCreateOptionsResult =
	| GitLabIssueWriteFailure
	| (GitLabIssueWriteContext & {
			ok: true;
			fields: readonly GitLabIssueWriteField[];
			createCapability: GitLabIssueWriteCapability;
	  });

export type GitLabIssueWriteOptionsResult =
	| GitLabIssueWriteFailure
	| (GitLabIssueWriteSuccess & {
			fields: readonly GitLabIssueWriteField[];
			capabilities: Record<'edit' | 'close' | 'reopen' | 'delete', GitLabIssueWriteCapability>;
	  });

export type GitLabIssueWriteResult = GitLabIssueWriteFailure | GitLabIssueWriteSuccess;
export type GitLabIssueWriteTargetResult = GitLabIssueWriteResult;
