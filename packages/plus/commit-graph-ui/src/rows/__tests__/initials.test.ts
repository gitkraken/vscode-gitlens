import * as assert from 'assert';
import { initials } from '../initials.js';

suite('row initials', () => {
	test('keeps an emoji whole so the initials stay URI-encodable', () => {
		for (const name of ['Release Bot 🤖', '🤖 Bot', '🤖']) {
			const value = initials(name);
			assert.doesNotThrow(() => encodeURIComponent(value), name);
		}
		assert.strictEqual(initials('Release Bot 🤖'), 'R🤖');
		assert.strictEqual(initials('🤖'), '🤖');
	});

	test('still takes the first and last initials of a plain name', () => {
		assert.strictEqual(initials('Eric Amodio (you)'), 'EA');
		assert.strictEqual(initials('eric'), 'ER');
	});
});
