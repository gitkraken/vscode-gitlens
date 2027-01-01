import { invalidIssueCommentPrepare, invalidIssueCommentRead, invalidIssueCommentWrite } from './issueComments.js';
import { isIssueConversationPrepare, isIssueConversationRead, isIssueConversationWrite } from './issueConversation.js';
import { isIssuePage, isObject } from './issueInput.js';
import { isIssueReactionPrepare, isIssueReactionsRead, isIssueReactionWrite } from './issueReactions.js';

function forPullRequest<T>(validate: (input: unknown) => T): (input: unknown) => T {
	return input =>
		validate(
			isObject(input) ? { ...input, issue: input.pullRequest, issueRepositoryId: input.repositoryId } : undefined,
		);
}

export const isPullRequestCommentsPage = forPullRequest(isIssuePage);
export const invalidPullRequestCommentRead = forPullRequest(invalidIssueCommentRead);
export const invalidPullRequestCommentPrepare = forPullRequest(invalidIssueCommentPrepare);
export const invalidPullRequestCommentWrite = forPullRequest(invalidIssueCommentWrite);
export const isPullRequestReactionsRead = forPullRequest(isIssueReactionsRead);
export const isPullRequestReactionPrepare = forPullRequest(isIssueReactionPrepare);
export const isPullRequestReactionWrite = forPullRequest(isIssueReactionWrite);
export const isPullRequestConversationRead = forPullRequest(isIssueConversationRead);

function isLockChange(input: unknown): boolean {
	return isObject(input) && (input.action === 'lock' || input.action === 'unlock');
}

export const isPullRequestConversationPrepare = forPullRequest(
	input => isLockChange(input) && isIssueConversationPrepare(input),
);
export const isPullRequestConversationWrite = forPullRequest(
	input => isLockChange(input) && isIssueConversationWrite(input),
);
