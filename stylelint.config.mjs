// @ts-check
import postcssLit from 'postcss-lit';
import postcssScss from 'postcss-scss';
import recessOrder from 'stylelint-config-recess-order';

/**
 * Stylelint configuration for GitLens webview styles.
 *
 * Two CSS surfaces, two syntaxes:
 *   - `**\/*.scss`                  light-DOM global stylesheets   -> postcss-scss
 *   - app and package `*.ts` Lit files             shadow-DOM styles  -> postcss-lit
 *
 * The custom-syntax modules are imported and passed as objects rather than by name:
 * under pnpm's strict node_modules, stylelint (running from the store) cannot resolve a
 * bare `customSyntax` string against the project's node_modules.
 *
 * Browser support is read from `.browserslistrc` (the Electron behind our minimum VS Code) by the
 * no-unsupported-browser-features plugin — kept as warnings so a new feature surfaces
 * without hard-failing the build.
 *
 * oxfmt owns whitespace/formatting; stylelint owns conventions, property ordering
 * (recess-order, auto-fixable), and browser-support. The two don't overlap.
 */

/** Relaxations shared by both surfaces to fit existing, established GitLens conventions. */
const sharedRules = {
	// Tokens use prefixes (--gl-*, --vscode-*, --wa-*, --gk-*) and `--name--modifier` suffixes
	'custom-property-pattern': null,
	// Existing class/keyframes naming predates stylelint; not worth churning
	'selector-class-pattern': null,
	'keyframes-name-pattern': null,
	// High false-positive rate on real-world stylesheets
	'no-descending-specificity': null,
	// Dense token blocks intentionally omit blank lines between custom properties
	'custom-property-empty-line-before': null,
	// Mirrors custom-property-empty-line-before: comments are written inline against the code they
	// document, and oxfmt owns whitespace — leaving this on rewrites files on every fix-on-save,
	// shifting comment lines (notably in Lit `css``` templates round-tripped through postcss-lit)
	'comment-empty-line-before': null,
	// Intentional, hand-written prefixes required for browser support (-webkit-mask-*, -webkit-line-clamp, …)
	'property-no-vendor-prefix': null,
	// `var(--vscode-font-*)` carries its own fallback; icon fonts (codicon) must NOT get a generic fallback
	'font-family-no-missing-generic-family-keyword': null,
	// Elevation: a `--gl-shadow-*` tier must be applied via the elevated-surface helper (Lit
	// `elevatedSurface` / SCSS `@include elevated-surface`), which pairs it with the border that
	// survives high-contrast (where the shadow vanishes). Applying it raw on `box-shadow` skips that
	// border and silently regresses HC. Rare intentional exceptions (a vendored `!important` override,
	// a directional sheet that can't take a full border) opt out with a `stylelint-disable-line`.
	'declaration-property-value-disallowed-list': [
		{
			'box-shadow': ['/--gl-shadow-/'],
			'text-align': ['left', 'right'],
			float: ['left', 'right'],
			clear: ['left', 'right'],
			'font-size': [
				'/^(1\\.(4\\d*[1-9]|[5-9]\\d*)|[2-9](\\.\\d+)?|\\d{2,}(\\.\\d+)?)rem$/',
				'/^(1[5-9]|[2-9]\\d|\\d{3,})(\\.\\d+)?px$/',
			],
		},
		{
			message: (prop, value) => {
				if (prop === 'box-shadow') {
					return 'Apply --gl-shadow-* via the elevated-surface helper (Lit `elevatedSurface` / SCSS `@include elevated-surface`), not raw on box-shadow — see docs/webview-styling.md';
				}

				if (prop === 'font-size') {
					return `"font-size: ${value}" is above the 14px step — use --gl-font-xl for titles, or --code-icon-size to size an icon; see docs/webview-styling.md#typography`;
				}

				return `"${prop}: ${value}" does not mirror in RTL — use start/end (or inline-start/inline-end); see docs/webview-styling.md#rtl`;
			},
		},
	],
	'property-disallowed-list': [
		[
			'/^(margin|padding|border)-(left|right)(-.*)?$/',
			'/^border-(top|bottom)-(left|right)-radius$/',
			'left',
			'right',
		],
		{
			message: prop =>
				`"${prop}" does not mirror in RTL — use the logical inline property (…-inline-start/-end, inset-inline-*, border-{start,end}-{start,end}-radius); see docs/webview-styling.md#rtl`,
		},
	],
};

/**
 * Pre-existing violations that are intentional or low-value enough to keep as warnings rather than
 * fix or hard-fail on. (The duplicate-custom-property, empty-block, deprecated-keyword, and bad-unit
 * findings from the rollout have since been fixed and those rules now run at their default error level.)
 * Promote any of these back to error if/when the remaining instances are addressed.
 */
const deferredToWarning = {
	// Intentional: `clip: rect(…)` visually-hidden a11y hack + vendored -webkit-box-pack in diff2html CSS
	'property-no-deprecated': [true, { severity: 'warning' }],
	// Mostly deliberate organizational splits (:root/body, theme override blocks, component base + state)
	'no-duplicate-selectors': [true, { severity: 'warning' }],
	// One non-combinable grid-template in rebase.css.ts
	'declaration-block-no-redundant-longhand-properties': [true, { severity: 'warning' }],
	// Cosmetic ordering, inherited from stylelint-config-recess-order rather than chosen here — and the
	// only hazard real ordering carries, a shorthand silently resetting a longhand, is caught separately
	// by `declaration-block-no-shorthand-property-overrides`. Kept reported but non-blocking because its
	// --fix can't be used on the Lit surface (same postcss-lit write-back that disables `value-keyword-case`
	// below, plus it re-indents `css` templates), so violations can't be cleared in one command.
	// Re-specifies recess-order's own property list because stylelint has no severity-only override.
	'order/properties-order': [recessOrder.rules['order/properties-order'], { severity: 'warning' }],
};

export default {
	plugins: ['stylelint-no-unsupported-browser-features'],
	rules: {
		'plugin/no-unsupported-browser-features': [
			true,
			{
				severity: 'warning',
				ignore: [
					// Supported on our Electron target; caniuse flags them conservatively.
					'css-display-contents',
					'css-clip-path',
					'text-decoration',
					'multicolumn',
					// Flagged only by Firefox/Safari, and each verified against the caniuse note as not
					// affecting the values we use (e.g. the mix-blend-mode partial is hue/saturation/color/
					// luminosity; we use soft-light). Reopen individually before relying on a new value.
					'intrinsic-width',
					'text-size-adjust',
					'css-touch-action',
					'css-mixblendmode',
					'css-marker-pseudo',
					// SEE: caniuse's note on Safari is stale; MDN BCD has unprefixed `isolate`/`plaintext` since Safari 11 (https://github.com/mdn/browser-compat-data/blob/main/css/properties/unicode-bidi.json)
					'css-unicode-bidi',
				],
			},
		],
	},
	overrides: [
		{
			files: ['**/*.scss'],
			customSyntax: postcssScss,
			extends: ['stylelint-config-standard-scss', 'stylelint-config-recess-order'],
			rules: {
				...sharedRules,
				...deferredToWarning,
				'scss/dollar-variable-pattern': null,
				'scss/percent-placeholder-pattern': null,
				'scss/at-mixin-pattern': null,
			},
		},
		{
			files: [
				'src/webviews/apps/**/*.ts',
				'packages/components/src/**/*.ts',
				'packages/plus/commit-graph-ui/src/**/*.ts',
			],
			customSyntax: postcssLit,
			extends: ['stylelint-config-standard', 'stylelint-config-recess-order'],
			rules: {
				...sharedRules,
				...deferredToWarning,
				// .ts files without a `css``` template parse to an empty stylesheet under postcss-lit
				'no-empty-source': null,
				// postcss-lit substitutes `${…}` interpolations with placeholder tokens this rule can't validate
				'declaration-property-value-no-unknown': null,
				// `value-keyword-case`'s --fix rewrites every declaration value; under postcss-lit that write-back
				// clobbers the `${…}` interpolation placeholders and persists raw `postcss_lit_N` tokens to source
				// (corrupting `unsafeCSS` color vars). Disable it on the Lit surface — authors already write
				// keywords lowercase, so there's nothing to gain and a real corruption vector to lose.
				'value-keyword-case': null,
			},
		},
		{
			// KEEP: the engine is pinned dir="ltr" by the graph app; only the overview bar mirrors, so it stays guarded
			files: [
				'packages/plus/commit-graph-ui/src/**/*.{css,scss}',
				'packages/plus/commit-graph-ui/src/**/!(overviewBar.css).ts',
			],
			rules: {
				'property-disallowed-list': null,
				'declaration-property-value-disallowed-list': [
					{ 'box-shadow': ['/--gl-shadow-/'] },
					{
						message:
							'Apply --gl-shadow-* via the elevated-surface helper (Lit `elevatedSurface` / SCSS `@include elevated-surface`), not raw on box-shadow — see docs/webview-styling.md',
					},
				],
			},
		},
		{
			// Vendored upstream CSS (highlight.js + diff2html) — exempt from rules its source style violates,
			// without weakening those rules (incl. property ordering) for first-party code.
			files: ['**/composer/components/diff/diff.css.ts'],
			customSyntax: postcssLit,
			rules: {
				'order/properties-order': null,
				'declaration-block-no-duplicate-properties': null,
			},
		},
	],
};
