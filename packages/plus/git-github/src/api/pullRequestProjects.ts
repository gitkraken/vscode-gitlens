import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';
import type { IssueWriteResult } from './issueWrites.js';
import type { GitHubPullRequestWriteTarget, PullRequestNode, RepositoryNode } from './pullRequestWrites.js';
import { isCanonicalPullRequest, isValidTarget, repositoryFields } from './pullRequestWrites.js';

export type GitHubPullRequestProjectTarget =
	| {
			ok: true;
			pullRequest: {
				owner: string;
				repo: string;
				number: number;
				nodeId: string;
				url: string;
				title: string;
				state: 'open' | 'closed' | 'merged';
			};
			repositoryNodeId: string;
	  }
	| Extract<IssueWriteResult, { ok: false }>;

export async function readGitHubPullRequestProjectTarget(
	graphql: GraphqlRequest,
	input: GitHubPullRequestWriteTarget,
	origin = 'https://github.com',
): Promise<GitHubPullRequestProjectTarget> {
	if (!isValidTarget(input)) return { ok: false, reason: 'invalid-input' };

	type ProjectPullRequest = Pick<PullRequestNode, 'id' | 'number' | 'url' | 'title' | 'state' | 'repository'> & {
		__typename: string;
	};
	const { owner, repo, number, expectedNodeId } = input;
	const data = await graphql<{ repository: (RepositoryNode & { pullRequest: ProjectPullRequest | null }) | null }>(
		`query PullRequestProjectTarget($owner:String!, $repo:String!, $number:Int!) {
			repository(owner:$owner, name:$repo, followRenames:false) {
				${repositoryFields}
				pullRequest(number:$number) {
					__typename id number url title state repository { id owner { login } name }
				}
			}
		}`,
		{ owner: owner, repo: repo, number: number },
	);
	const repository = data?.repository;
	const pr = repository?.pullRequest;
	if (
		!repository?.id?.trim() ||
		!repository.owner?.login ||
		!repository.name ||
		pr?.id !== expectedNodeId ||
		!pr.repository?.owner?.login ||
		!pr.repository.name ||
		typeof pr.url !== 'string' ||
		!isCanonicalPullRequest(input, repository, pr, origin) ||
		pr.url.toLowerCase() !== `${origin}/${owner}/${repo}/pull/${number}`.toLowerCase()
	) {
		return { ok: false, reason: 'not-found' };
	}
	if (repository.isArchived || repository.isDisabled || repository.isLocked) {
		return { ok: false, reason: 'forbidden' };
	}
	if (
		repository.isArchived !== false ||
		repository.isDisabled !== false ||
		repository.isLocked !== false ||
		typeof pr.title !== 'string' ||
		(pr.state !== 'OPEN' && pr.state !== 'CLOSED' && pr.state !== 'MERGED')
	) {
		return { ok: false, reason: 'unknown' };
	}

	return {
		ok: true,
		pullRequest: {
			owner: repository.owner.login,
			repo: repository.name,
			number: pr.number,
			nodeId: pr.id,
			url: pr.url,
			title: pr.title,
			state: pr.state === 'OPEN' ? 'open' : pr.state === 'CLOSED' ? 'closed' : 'merged',
		},
		repositoryNodeId: repository.id,
	};
}
