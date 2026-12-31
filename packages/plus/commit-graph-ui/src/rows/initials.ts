export function initials(name: string): string {
	// The current user's display name can arrive as `<name> (you)` (`formatCurrentUserDisplayName`,
	// style `nameAndYou`) — a qualifier, not a name part; without stripping it the "(you)" token wins
	// the last-name slot and the avatar reads "E(" instead of the real first/last initials.
	const parts = name
		.replace(/ \(you\)$/, '')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	if (parts.length === 0) return '?';

	// Split by code point, not UTF-16 unit: half of an emoji's surrogate pair makes the gutter's
	// `encodeURIComponent` throw and blanks the whole graph (#6760).
	const first = [...parts[0]];
	if (parts.length === 1) return first.slice(0, 2).join('').toUpperCase();

	const last = parts.at(-1) ?? parts[0];
	return (first[0] + [...last][0]).toUpperCase();
}
