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

export function isBranchName(name: unknown): name is string {
	return (
		typeof name === 'string' &&
		name.length > 0 &&
		!name.startsWith('refs/') &&
		!name.startsWith('-') &&
		![...name].some(character => character <= ' ' || '~^:?*[\\"\x7f'.includes(character)) &&
		!name.includes('..') &&
		!name.includes('@{') &&
		name !== '@' &&
		!name.endsWith('.') &&
		name.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
	);
}
