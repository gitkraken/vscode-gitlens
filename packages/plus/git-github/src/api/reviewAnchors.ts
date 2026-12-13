import { RequestError } from '@octokit/request-error';
import { diffHunkRegex } from '@gitlens/git/parsers/diffParser.js';
import type { ReviewRequestTransport } from './pullRequestReviewRequests.js';
import type { PullRequestReviewFailure, PullRequestReviewInlineComment } from './pullRequestReviews.js';

const comparisonFileLimit = 300;

function validLine(line: number): boolean {
	return Number.isInteger(line) && line > 0 && line <= 2147483647;
}

function isAnchor(comment: PullRequestReviewInlineComment): boolean {
	return (
		typeof comment.path === 'string' &&
		comment.path.length > 0 &&
		validLine(comment.line) &&
		(comment.side === 'LEFT' || comment.side === 'RIGHT') &&
		(comment.startLine === undefined
			? comment.startSide === undefined
			: validLine(comment.startLine) && comment.startLine < comment.line && comment.startSide === comment.side)
	);
}

function containsAnchor(patch: string, comment: PullRequestReviewInlineComment): boolean {
	const left = comment.side === 'LEFT';
	const start = comment.startLine ?? comment.line;
	let oldLine = 0;
	let newLine = 0;
	let found = false;
	let inHunk = false;
	for (const row of patch.split('\n')) {
		const header = diffHunkRegex.exec(row);
		if (header) {
			oldLine = Number(header[1]);
			newLine = Number(header[3]);
			found = false;
			inHunk = true;
			continue;
		}

		if (!inHunk || row.startsWith('\\')) continue;
		if (![' ', '+', '-'].includes(row[0])) return false;

		const line = left ? oldLine : newLine;
		if (left ? row.startsWith('-') : !row.startsWith('-')) {
			if (line === start) {
				found = true;
			}

			if (line === comment.line && found) return true;
		}

		if (!row.startsWith('+')) {
			oldLine++;
		}
		if (!row.startsWith('-')) {
			newLine++;
		}
	}

	return false;
}

export async function reviewComparison(
	repositoryId: string,
	base: string,
	head: string,
	transport: ReviewRequestTransport,
): Promise<{ filename: string; patch?: string }[] | undefined> {
	if (!/^[1-9]\d*$/.test(repositoryId) || ![base, head].every(sha => /^[a-f0-9]{40}$/i.test(sha))) return undefined;

	const { data } = await transport.rest<{
		files: { filename: string; patch?: string }[];
		base_commit: { sha: string };
	}>('GET /repositories/{repository_id}/compare/{base}...{head}', {
		repository_id: repositoryId,
		base: base,
		head: head,
	});
	return data.base_commit?.sha === base && Array.isArray(data.files) ? data.files : undefined;
}

export async function validateReviewAnchors(
	comments: PullRequestReviewInlineComment[],
	repositoryId: string,
	base: string,
	head: string,
	transport: ReviewRequestTransport,
): Promise<PullRequestReviewFailure | undefined> {
	const invalid = comments.findIndex(comment => !isAnchor(comment));
	if (invalid >= 0) return { ok: false, reason: 'invalid-anchor', commentIndex: invalid };

	const files = await reviewComparison(repositoryId, base, head, transport).catch((ex: unknown) => {
		if (transport.origin && ex instanceof RequestError && [404, 405, 410, 501].includes(ex.status)) {
			return undefined;
		}

		throw ex;
	});
	if (!files) return { ok: false, reason: transport.origin ? 'unsupported' : 'unknown' };

	for (const [index, comment] of comments.entries()) {
		const file = files.find(item => item.filename === comment.path);
		if (file == null ? files.length >= comparisonFileLimit : !file.patch) {
			return { ok: false, reason: 'invalid-anchor', commentIndex: index, unverifiable: true };
		}

		if (!file?.patch || !containsAnchor(file.patch, comment)) {
			return { ok: false, reason: 'invalid-anchor', commentIndex: index };
		}
	}

	return undefined;
}
