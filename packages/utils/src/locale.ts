export type TextDirection = 'ltr' | 'rtl';

type LocaleWithTextInfo = Intl.Locale & { getTextInfo?: () => { direction: TextDirection } };

const rtlLanguageSubtags = new Set([
	'ar',
	'he',
	'iw',
	'fa',
	'ur',
	'ps',
	'sd',
	'ug',
	'yi',
	'ji',
	'dv',
	'ckb',
	'syr',
	'arc',
]);

const rtlScriptSubtags = new Set(['arab', 'hebr', 'thaa', 'syrc', 'nkoo', 'adlm']);

function getIntlTextDirection(locale: string): TextDirection | undefined {
	try {
		const intlLocale: LocaleWithTextInfo = new Intl.Locale(locale);
		return intlLocale.getTextInfo?.().direction;
	} catch {
		return undefined;
	}
}

export function getTextDirection(locale: string | undefined): TextDirection {
	if (!locale) return 'ltr';

	const direction = getIntlTextDirection(locale);
	if (direction != null) return direction;

	const subtags = locale.toLowerCase().split(/[-_]/);
	const [language] = subtags;
	if (rtlLanguageSubtags.has(language)) return 'rtl';

	for (const subtag of subtags) {
		if (rtlScriptSubtags.has(subtag)) return 'rtl';
	}

	return 'ltr';
}

const firstStrongCharRegex = /\p{L}/u;
const rtlScriptCharRegex =
	/[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u;

export function getContentDirection(text: string): TextDirection {
	const char = firstStrongCharRegex.exec(text)?.[0];
	return char != null && rtlScriptCharRegex.test(char) ? 'rtl' : 'ltr';
}
