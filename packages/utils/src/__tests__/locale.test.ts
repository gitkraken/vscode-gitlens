import * as assert from 'assert';
import { getContentDirection, getTextDirection } from '../locale.js';

suite('Locale Test Suite', () => {
	suite('getTextDirection', () => {
		test('returns ltr for LTR locales', () => {
			assert.strictEqual(getTextDirection('en'), 'ltr');
			assert.strictEqual(getTextDirection('en-US'), 'ltr');
			assert.strictEqual(getTextDirection('es'), 'ltr');
			assert.strictEqual(getTextDirection('zh-cn'), 'ltr');
		});

		test('returns rtl for RTL locales', () => {
			assert.strictEqual(getTextDirection('ar'), 'rtl');
			assert.strictEqual(getTextDirection('ar-SA'), 'rtl');
			assert.strictEqual(getTextDirection('he'), 'rtl');
			assert.strictEqual(getTextDirection('he-IL'), 'rtl');
			assert.strictEqual(getTextDirection('fa-IR'), 'rtl');
			assert.strictEqual(getTextDirection('ur'), 'rtl');
			assert.strictEqual(getTextDirection('pa-Arab'), 'rtl');
			assert.strictEqual(getTextDirection('ckb'), 'rtl');
		});

		test('returns ltr for undefined, empty, and invalid tags', () => {
			assert.strictEqual(getTextDirection(undefined), 'ltr');
			assert.strictEqual(getTextDirection(''), 'ltr');
			assert.strictEqual(getTextDirection('not a tag!!'), 'ltr');
		});

		suite('fallback (no Intl Locale Info API)', () => {
			let original: (() => { direction: string }) | undefined;

			setup(() => {
				original = (Intl.Locale.prototype as { getTextInfo?: () => { direction: string } }).getTextInfo;
				delete (Intl.Locale.prototype as { getTextInfo?: () => { direction: string } }).getTextInfo;
			});

			teardown(() => {
				if (original != null) {
					(Intl.Locale.prototype as { getTextInfo?: () => { direction: string } }).getTextInfo = original;
				}
			});

			test('falls back to language-subtag matching', () => {
				assert.strictEqual(getTextDirection('en'), 'ltr');
				assert.strictEqual(getTextDirection('ar'), 'rtl');
				assert.strictEqual(getTextDirection('he-IL'), 'rtl');
				assert.strictEqual(getTextDirection('fa-IR'), 'rtl');
				assert.strictEqual(getTextDirection('pa-Arab'), 'rtl');
			});

			test('falls back to ltr for undefined, empty, and invalid tags', () => {
				assert.strictEqual(getTextDirection(undefined), 'ltr');
				assert.strictEqual(getTextDirection(''), 'ltr');
				assert.strictEqual(getTextDirection('not a tag!!'), 'ltr');
			});
		});
	});

	suite('getContentDirection', () => {
		test('returns the direction of the first strong character', () => {
			assert.strictEqual(getContentDirection('Fixes the parser'), 'ltr');
			assert.strictEqual(getContentDirection('מתקן את המנתח'), 'rtl');
			assert.strictEqual(getContentDirection('إصلاح المحلل'), 'rtl');
			assert.strictEqual(getContentDirection('Fixes מתקן'), 'ltr');
			assert.strictEqual(getContentDirection('מתקן Fixes'), 'rtl');
		});

		test('skips neutral and weak characters', () => {
			assert.strictEqual(getContentDirection('#123 - מתקן'), 'rtl');
			assert.strictEqual(getContentDirection('🐛 (2) Fixes'), 'ltr');
			assert.strictEqual(getContentDirection('١٢٣ Fixes'), 'ltr');
		});

		test('returns ltr when there is no strong character', () => {
			assert.strictEqual(getContentDirection(''), 'ltr');
			assert.strictEqual(getContentDirection('123 - 🐛'), 'ltr');
		});
	});
});
