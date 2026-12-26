export function cloneIssueInput<T>(input: T): T | undefined {
	try {
		return structuredClone(input);
	} catch {
		return undefined;
	}
}

export function isObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object';
}

export function hasText(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isRepositorySegment(value: unknown): boolean {
	return typeof value === 'string' && /^[\w.-]+$/.test(value) && value !== '.' && value !== '..';
}

export function isIssuePin(issue: unknown, requireNodeId: boolean): boolean {
	if (!isObject(issue)) return false;

	const { owner, repo, number, expectedNodeId } = issue;
	return (
		isRepositorySegment(owner) &&
		isRepositorySegment(repo) &&
		typeof number === 'number' &&
		Number.isInteger(number) &&
		number > 0 &&
		number <= 2_147_483_647 &&
		(requireNodeId || expectedNodeId !== undefined ? hasText(expectedNodeId) : true)
	);
}

export function isCommentRef(input: Record<string, unknown>): boolean {
	const { commentId, databaseId } = input;
	if (databaseId === undefined) return hasText(commentId);

	return commentId === undefined && typeof databaseId === 'string' && /^[1-9]\d{0,18}$/.test(databaseId);
}
