export function isWriteIdentifier(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.trim() === value &&
		![...value].some(character => character < ' ' || character === '\x7f')
	);
}

export function isPositiveInt32(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

export function sameIdentifier(actual: unknown, expected: string): boolean {
	return typeof actual === 'string' && actual.toLowerCase() === expected.toLowerCase();
}

export function isCommitSha(sha: unknown): sha is string {
	return typeof sha === 'string' && /^(?!0{40}$)[\da-f]{40}$/i.test(sha);
}
