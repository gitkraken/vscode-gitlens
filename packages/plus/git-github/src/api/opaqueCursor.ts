import { base64, fromBase64ToString } from '@gitlens/utils/base64.js';

export function encodeOpaqueCursor(value: object): string {
	return base64(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeOpaqueCursor(cursor: string): Record<string, unknown> | undefined {
	if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return undefined;

	let parsed: unknown;
	try {
		parsed = JSON.parse(
			fromBase64ToString(
				cursor
					.replace(/-/g, '+')
					.replace(/_/g, '/')
					.padEnd(Math.ceil(cursor.length / 4) * 4, '='),
			),
		);
	} catch {
		return undefined;
	}
	return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)
		: undefined;
}
