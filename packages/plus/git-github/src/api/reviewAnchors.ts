import { RequestError } from '@octokit/request-error';
import { diffHunkRegex } from '@gitlens/git/parsers/diffParser.js';
import type { ReviewRequestTransport } from './pullRequestReviewRequests.js';
import type {
	PullRequestDiffFile,
	PullRequestReviewFailure,
	PullRequestReviewFileComment,
	PullRequestReviewInlineComment,
} from './pullRequestReviews.js';

export const comparisonFileLimit = 300;

function validLine(line: number): boolean {
	return Number.isInteger(line) && line > 0 && line <= 2147483647;
}

function isAnchor(comment: PullRequestReviewInlineComment | PullRequestReviewFileComment): boolean {
	if (typeof comment.path !== 'string' || !comment.path.length) return false;
	if (comment.subjectType === 'FILE') {
		return (
			comment.line === undefined &&
			comment.side === undefined &&
			comment.startLine === undefined &&
			comment.startSide === undefined
		);
	}

	return (
		(comment.subjectType === undefined || comment.subjectType === 'LINE') &&
		validLine(comment.line) &&
		(comment.side === 'LEFT' || comment.side === 'RIGHT') &&
		(comment.startLine === undefined
			? comment.startSide === undefined
			: validLine(comment.startLine) && comment.startLine < comment.line && comment.startSide === comment.side)
	);
}

type ComparisonFile = {
	filename: string;
	previous_filename?: string;
	status: string;
	patch?: string;
	additions: number;
	deletions: number;
};

export function parseReviewFile(file: ComparisonFile): PullRequestDiffFile {
	const result: PullRequestDiffFile = {
		path: file.filename,
		status: file.status,
		...(file.previous_filename && { previousPath: file.previous_filename }),
		hunks: [],
	};
	if (typeof file.patch !== 'string' || !file.patch) return { ...result, unavailable: 'missing-patch' };

	const hunks = parseHunks(file);
	return hunks ? { ...result, hunks: hunks } : { ...result, unavailable: 'invalid-patch' };
}

function parseHunks(file: ComparisonFile): PullRequestDiffFile['hunks'] | undefined {
	const hunks: PullRequestDiffFile['hunks'] = [];
	let oldLine = 0;
	let newLine = 0;
	let oldEnd = 0;
	let newEnd = 0;
	let additions = 0;
	let deletions = 0;
	const rows = file.patch?.split('\n') ?? [];
	if (rows.at(-1) === '') {
		rows.pop();
	}
	for (const row of rows) {
		const header = diffHunkRegex.exec(row);
		if (header) {
			if (header[2] === '0' && header[4] === '0') return undefined;

			if (oldLine !== oldEnd || newLine !== newEnd || Number(header[1]) < oldEnd || Number(header[3]) < newEnd) {
				return undefined;
			}

			oldLine = Number(header[1]);
			newLine = Number(header[3]);
			oldEnd = oldLine + Number(header[2] ?? 1);
			newEnd = newLine + Number(header[4] ?? 1);
			hunks.push({ header: row, lines: [] });
			continue;
		}

		const lines = hunks.at(-1)?.lines;
		if (!lines) return undefined;
		if (row === '\\ No newline at end of file') {
			if (!lines.length || lines.at(-1)?.kind === 'marker') return undefined;

			lines.push({ kind: 'marker', text: row });
			continue;
		}

		const text = row.slice(1);
		if (!row.startsWith('+') && (!validLine(oldLine) || oldLine >= oldEnd)) return undefined;
		if (!row.startsWith('-') && (!validLine(newLine) || newLine >= newEnd)) return undefined;

		switch (row[0]) {
			case '+':
				lines.push({ kind: 'addition', text: text, right: newLine++ });
				additions++;
				break;
			case '-':
				lines.push({ kind: 'deletion', text: text, left: oldLine++ });
				deletions++;
				break;
			case ' ':
				lines.push({ kind: 'context', text: text, left: oldLine++, right: newLine++ });
				break;
			default:
				return undefined;
		}
	}
	if (
		!hunks.length ||
		additions + deletions === 0 ||
		oldLine !== oldEnd ||
		newLine !== newEnd ||
		(file.additions != null && file.additions !== additions) ||
		(file.deletions != null && file.deletions !== deletions)
	) {
		return undefined;
	}
	return hunks;
}

function containsAnchor(hunks: PullRequestDiffFile['hunks'], comment: PullRequestReviewInlineComment): boolean {
	return hunks.some(hunk => {
		let found = false;
		for (const row of hunk.lines) {
			const line = comment.side === 'LEFT' ? (row.kind === 'deletion' ? row.left : undefined) : row.right;
			if (line === (comment.startLine ?? comment.line)) {
				found = true;
			}
			if (found && line === comment.line) return true;
		}
		return false;
	});
}

export async function reviewComparison(
	repositoryId: string,
	base: string,
	head: string,
	transport: ReviewRequestTransport,
): Promise<ComparisonFile[] | undefined> {
	const areFullShas = [base, head].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha));
	if (!/^[1-9]\d*$/.test(repositoryId) || !areFullShas) return undefined;

	const { data } = await transport.rest<{
		files: ComparisonFile[];
		base_commit: { sha: string };
	}>('GET /repositories/{repository_id}/compare/{base}...{head}', {
		repository_id: repositoryId,
		base: base,
		head: head,
	});
	return data.base_commit?.sha === base && Array.isArray(data.files) ? data.files : undefined;
}

export async function validateReviewAnchors(
	comments: (PullRequestReviewInlineComment | PullRequestReviewFileComment)[],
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

	const parsed = new Map<string, PullRequestDiffFile['hunks']>();
	for (const [index, comment] of comments.entries()) {
		const file = files.find(item => item.filename === comment.path);
		if (!file) {
			return {
				ok: false,
				reason: 'invalid-anchor',
				commentIndex: index,
				...(files.length >= comparisonFileLimit && { unverifiable: true }),
			};
		}
		if (comment.subjectType === 'FILE') continue;

		const hunks = parsed.get(file.filename) ?? parseHunks(file);
		if (!hunks) return { ok: false, reason: 'invalid-anchor', commentIndex: index, unverifiable: true };
		if (!containsAnchor(hunks, comment)) return { ok: false, reason: 'invalid-anchor', commentIndex: index };

		parsed.set(comment.path, hunks);
	}

	return undefined;
}
