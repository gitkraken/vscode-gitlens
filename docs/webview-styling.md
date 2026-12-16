# Webview Styling

Reference for authoring CSS in the GitLens webviews (`src/webviews/apps/`). Covers the foundations every webview shares — the `rem` base, custom-property prefix conventions, and the GitLens design tokens — plus the elevation system (stacking + shadows).

For what GitLens UI should look and sound like, and which rules apply where, see [`DESIGN.md`](../DESIGN.md). This doc is the reference for the values.

Webview CSS lives in two forms: `.scss` files and Lit `css` template strings inside `.ts` components. The same tokens and conventions apply to both.

> Shared tokens are defined on `:root` and inherit through shadow DOM into Lit components. [`shared/styles/foundation.scss`](../src/webviews/apps/shared/styles/foundation.scss) bundles the token files (`tokens.scss`, `theme.scss`, `colors.scss`), and webpack adds it to every webview entry, so it ships once as `shared.css`, linked ahead of each app's own stylesheet. Don't `@use` the token files from an app stylesheet: that puts a second copy in the app's bundle.

## Foundations

### `1rem = 10px`

The root sets `font-size: 62.5%`, so **`1rem = 10px`**. Multiply any `rem` by 10 to get pixels: `0.4rem = 4px`, `0.8rem = 8px`, `1.2rem = 12px`. `rem` and raw `px` are used interchangeably across the codebase and only line up under this base.

`em` does **not** follow this rule — it's relative to the local `font-size`.

The 62.5% base is set in `shared/styles/details-base.scss` and the entry SCSS of the graph, settings, welcome, rebase, timeline and allowed signers apps (7 sites total).

### Custom-property prefixes

The prefix signals ownership and intent. Three namespaces, kept separate **by design**:

| Prefix       | Owner        | Use                                                                                                                              |
| ------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `--gl-*`     | GitLens      | The standard prefix and the namespace to grow — shared GitLens primitives plus component-scoped props (e.g. `--button-padding`). |
| `--vscode-*` | VS Code      | Theme variables; the basis for theme-reactive color and font. **Use directly — don't wrap or alias them.**                       |
| `--gk-*`     | _deprecated_ | Left over from a removed library; not for new code. None remain in `src/` or `packages/`.                                        |

When you need a token VS Code doesn't provide, **derive it from `--vscode-*`** via `color-mix()` or relative color syntax — never hardcode a hex. This keeps the extension responsive to theme changes.

Color tokens are not covered here yet. The `--gl-color-*` roles (surface, border, divider, feedback, action) are defined in [`colors.scss`](../src/webviews/apps/shared/styles/colors.scss), whose header states the rules for adding one; the older `--color-*` layer is in [`theme.scss`](../src/webviews/apps/shared/styles/theme.scss).

## GitLens tokens (`--gl-*`)

Defined in [`tokens.scss`](../src/webviews/apps/shared/styles/tokens.scss). Typography, radius, spacing, and border width each have a scale that bridges to VS Code's own design tokens; motion (duration/easing) has a bespoke scale, because VS Code has no motion tokens to bridge.

### Typography

| Token                       | Value         | VS Code token         | Use                                                |
| --------------------------- | ------------- | --------------------- | -------------------------------------------------- |
| `--gl-font-micro`           | 1rem / 10px   | `fontSize.label3`     | tiny badge counts only                             |
| `--gl-font-sm`              | 1.1rem / 11px | `fontSize.body2`      | secondary metadata, dates, stats, chips            |
| `--gl-font-md`              | 1.2rem / 12px | `fontSize.label1`     | most-used mid step                                 |
| `--gl-font-base`            | 1.3rem / 13px | `fontSize.body1`      | primary body text, messages, controls              |
| `--gl-font-lg`              | 1.4rem / 14px | none                  | emphasized headline (commit subject, empty state)  |
| `--gl-font-xl`              | 1.8rem / 18px | `fontSize.heading2`   | page, settings section and feature gate titles     |
| `--gl-font-2xl`             | 2.6rem / 26px | `fontSize.heading1`   | largest heading; no use yet, ask before adding one |
| `--gl-font-weight-regular`  | 400           | `fontWeight.regular`  | normal text                                        |
| `--gl-font-weight-semibold` | 600           | `fontWeight.semiBold` | emphasis, headers                                  |

Each size bridges to the VS Code token listed (1.129+) and falls back to the `rem` value, which equals VS Code's default, so every supported version renders alike. Use the `--gl-font-*` token, not the VS Code one, which is undefined before 1.129. `fontSize.heading3` and `fontSize.label2` have no token of their own because they match `base` and `sm`. Don't use VS Code's `bodyFontSize*` tokens: they are deprecated in favor of `fontSize.*`.

Titles on `xl` that can appear in the side bar drop to `lg` when narrow. Size icons with `--code-icon-size` (default 16px), set on the icon itself because it inherits. Stylelint rejects a literal `font-size` above 14px. Two places size text in `em` on purpose and can exceed it: the Welcome page, which scales with the editor font size, and the shared banner's title, which scales with its surroundings.

The weight tokens bridge to `--vscode-fontWeight-regular` / `-semiBold` (1.129+). VS Code's ramp has only these two steps, so other weights in use (500, 700) are bespoke and stay literal.

`--gl-view-header-text-transform` (default `uppercase`) is the casing for GitLens headers that imitate VS Code's native view/section headers (`webview-pane` titles, graph sidebar/overview group headers). Under Modern UI it switches to `capitalize`, matching native headers, unless the user opts back into uppercase (`data-modern-ui-uppercase-view-headers`). Use it instead of a hardcoded `text-transform: uppercase` on such headers.

Under Modern UI those headers also take native header typography: `--gl-view-header-font-size` (`--gl-font-md`, 12px) and `--gl-view-header-font-weight` (semibold), plus `--gl-view-header-letter-spacing: normal` whenever they're capitalized. These three are defined only under `body[data-modern-ui]`, so consume them with the header's classic value as the fallback, e.g. `font-size: var(--gl-view-header-font-size, var(--gl-font-sm))`, which keeps the classic look when Modern UI is off.

The GitLens webview `<body>` carries `data-modern-ui`, `data-modern-ui-compact`, and `data-modern-ui-uppercase-view-headers` (boolean presence attributes mirroring VS Code's `.modern-ui*` workbench classes).

### Radius

Bridges to VS Code's `--vscode-cornerRadius-*` tokens (1.110+), with `rem` fallbacks.

| Token                | Value         | Use                               |
| -------------------- | ------------- | --------------------------------- |
| `--gl-radius-xs`     | 0.2rem / 2px  | small chips, tiny highlights      |
| `--gl-radius-sm`     | 0.4rem / 4px  | controls (buttons, inputs, diffs) |
| `--gl-radius-md`     | 0.6rem / 6px  | cards, callouts                   |
| `--gl-radius-lg`     | 0.8rem / 8px  | panels, popovers                  |
| `--gl-radius-xl`     | 1.2rem / 12px | large surfaces                    |
| `--gl-radius-circle` | 9999px        | pills and fully-rounded ends      |

Use `50%` (not `--gl-radius-circle`) for true circles.

### Spacing

Bridges to VS Code's `--vscode-spacing-size*` tokens (1.110+), with `rem` fallbacks. Steps are named by pixels (`1rem = 10px`) and map to `spacing.size{px * 10}` — e.g. `--gl-space-8` → `--vscode-spacing-size80`.

| Token                                                                                                       | Value                                    |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `--gl-space-2` / `-4` / `-6` / `-8` / `-10` / `-12` / `-16` / `-20` / `-24` / `-28` / `-32` / `-36` / `-40` | 0.2rem … 4rem (the name is the px value) |

### Border width

| Token               | Value        | Use                          |
| ------------------- | ------------ | ---------------------------- |
| `--gl-border-width` | 0.1rem / 1px | border and outline thickness |

Bridges to `--vscode-strokeThickness` (1.110+), with a `rem` fallback.

### Controls & layout

| Token                                      | Value                 | Use                                                                                       |
| ------------------------------------------ | --------------------- | ----------------------------------------------------------------------------------------- |
| `--gl-input-border-radius`                 | `var(--gl-radius-sm)` | text-entry control radius (inputs, textareas); aliases `--gl-radius-sm`                   |
| `--gl-max-input`                           | 560px                 | AI / action input max-width                                                               |
| `--gl-panel-padding-inline-start` / `-end` | 1.2rem                | detail-panel inline padding (hosts may override)                                          |
| `--gitlens-gutter-width`                   | 20px                  | gutter width (in `theme.scss`)                                                            |
| `--gl-dir`                                 | 1 / -1                | inline-direction multiplier for `translateX` offsets with no logical form; `-1` under RTL |

### Motion

Bespoke: VS Code has no motion tokens to bridge.

| Token                               | Value                                  | Use                                        |
| ----------------------------------- | -------------------------------------- | ------------------------------------------ |
| `--gl-duration-x-slow`              | 300ms                                  | deliberate / largest movement              |
| `--gl-duration-slow`                | 250ms                                  |                                            |
| `--gl-duration-medium`              | 200ms                                  | default, the most common transition        |
| `--gl-duration-fast`                | 150ms                                  |                                            |
| `--gl-duration-x-fast`              | 100ms                                  | snappy micro-feedback (hover, focus, tint) |
| `--gl-ease-out` / `-in` / `-in-out` | `ease-out` / `ease-in` / `ease-in-out` | transition easing                          |
| `--gl-ease-spin`                    | `cubic-bezier(0.53, 0.21, 0.29, 0.67)` | codicon/glicon spin timing                 |

Long-running loop and effect timings (350ms and up: spinners, pulses, shimmers, scanners) stay literal. Their duration is intrinsic to the effect, not a UI-transition speed.

### What has no scale yet

Type larger than `--gl-font-lg` (page titles, empty states, gates) is intentional but has no tokens yet. Match the nearest existing use of the same kind; don't invent a new size.

## Elevation

Stacking and shadow share one mental model: the tier names line up 1:1, so a floating surface picks both from the same word — `z-index: var(--gl-z-popover)` pairs with `box-shadow: var(--gl-shadow-popover)`.

### Stacking — `--gl-z-*`

A semantic z-index scale for the few declarations that escape into a shared stacking context.

| Token            | Value | Use                                                         |
| ---------------- | ----- | ----------------------------------------------------------- |
| `--gl-z-buried`  | -2    | deepest — beneath a `behind` layer                          |
| `--gl-z-behind`  | -1    | decorative layer beneath in-flow siblings                   |
| `--gl-z-base`    | 0     | stacking-context anchor (prefer `isolation: isolate`)       |
| `--gl-z-raised`  | 1     | lowest raise in a shared light-DOM context                  |
| `--gl-z-sticky`  | 100   | pinned chrome (sticky headers, toolbars, rails, sashes)     |
| `--gl-z-cover`   | 200   | full-area blocking/dimming scrim over a region              |
| `--gl-z-sheet`   | 300   | panel-scoped modal sheet                                    |
| `--gl-z-popover` | 400   | anchored interactive surface (menus, row-hovers, dropdowns) |
| `--gl-z-tooltip` | 500   | topmost in-document content — never occluded                |

Rules:

- **Shadow-isolated internals need no token.** Keep small raw ordinals (`1` / `2` / `3`) and trap them with the shadow root or `isolation: isolate`.
- **Modals/dialogs are not a tier.** Use the top layer (`<dialog>.showModal()` / `[popover]`), which stacks above the whole scale by insertion order.
- **Floating surfaces (tooltips, popovers) render in the top layer** and need no tier; never raise a `--gl-z-*` tier to compete with them.
- **Guard:** a raw z-index climbing past ~100 is the signal to reach for a tier token, `isolation: isolate`, or the top layer — not a bigger number.

### Shadows — `--gl-shadow-*`

A small elevation scale whose tiers mirror the z-tiers. Every shadow derives from `--vscode-widget-shadow` (VS Code's single, pre-multiplied shadow color) and scales per-layer alpha with `color-mix(… N%, transparent)` — which only dials the theme's chosen intensity _down_, so shadows always track the active theme.

| Token                 | Pairs with          | Geometry                  | Example surfaces                              |
| --------------------- | ------------------- | ------------------------- | --------------------------------------------- |
| `--gl-shadow-raised`  | `raised` / `sticky` | 2-layer                   | sticky bars, hover lifts, settings screenshot |
| `--gl-shadow-popover` | `popover` / `cover` | 2-layer                   | popovers, autocomplete, select listbox        |
| `--gl-shadow-sheet`   | `sheet`             | 2-layer, casts **upward** | bottom-anchored detail sheet                  |
| `--gl-shadow-dialog`  | top modal layer     | 2-layer                   | `<dialog>`, `.popup`                          |
| `--gl-shadow-tooltip` | `tooltip`           | single-layer              | tooltips, hover widgets                       |

`--gl-shadow-color` is a **private base** — the single color the layered tokens mix from; never apply it to a surface directly.

`raised` / `popover` / `sheet` / `dialog` are **two-layer** (a tight contact shadow + a soft diffuse one with negative spread) because single-layer shadows look "stuck on" at those heights. `tooltip` stays **single-layer** on purpose, so GitLens hovers match the editor's native hover exactly. There's no numeric ladder and no speculative tiers — "no elevation" is just `box-shadow: none`, and a sticky bar reuses `raised`.

### The `elevated-surface` helper — always go through it

**Never apply a `--gl-shadow-*` token raw.** Use the helper, which pairs the shadow with a border (see [Forced-colors](#forced-colors--high-contrast), below). A lint rule flags raw usage.

**Lit** ([`elevation.css.ts`](../packages/components/src/components/styles/lit/elevation.css.ts)) — interpolate the `elevatedSurface` fragment into the elevated rule and set the knobs:

```css
:host {
	--gl-elevation: var(--gl-shadow-popover);
	/* override only for a surface that also wants a border in normal themes: */
	--gl-elevation-border-color: var(--gl-tooltip-border-color);
	/* …interpolate elevatedSurface here… */
}
```

**SCSS** ([`utils.scss`](../src/webviews/apps/shared/styles/utils.scss)) — for plain-SCSS surfaces that can't use a Lit `css` fragment (`.popup`, `settings`):

```scss
.popup {
	@include elevated-surface(var(--gl-shadow-dialog));
}
```

### Forced-colors / high-contrast

This follows VS Code's own widget convention: **shadow in normal themes, border in high-contrast — never both.** The host theme maps its high-contrast-only value onto the semantic `--color-contrast-border` token and leaves it **unset** in normal themes — not defaulted to `transparent`, which would still paint a real (if invisible) border and grow the box — so the border self-collapses to nothing there and appears only in high-contrast; the helper consumes only that host-neutral token across shadow boundaries, with no fallback of its own.

That self-collapsing default is also what makes it work inside Lit shadow roots, where neither signal VS Code itself uses is reliable: `@media (forced-colors)` reflects only _OS-level_ forced-colors (not a VS-Code-picked HC theme), and an ancestor `.vscode-high-contrast` selector lives _outside_ the shadow boundary. An inherited custom property crosses the boundary and covers both HC paths.

A surface that also wants a border in _normal_ themes (e.g. a dialog or dropdown that's always bordered) overrides `--gl-elevation-border-color` with an always-set semantic color such as `var(--color-view-header-border)`.

## RTL

The host sets `dir` on `<html>` (`getTextDirection()` in `@gitlens/utils/locale.js`, emitted next to `lang`), and the direction inherits into every shadow root. It is `rtl` only when VS Code's display language is right-to-left **and** GitLens has a catalog for it; an RTL language GitLens is not translated into stays `ltr`, because a mirrored layout around English strings reads worse than an unmirrored one. Anything that positions along the inline axis is written logically so the layout mirrors on its own once such a catalog ships. `pnpm run lint:css` enforces the longhand rules on both the SCSS and Lit surfaces.

### Write logical, not physical

| Physical (rejected by lint unless noted)           | Logical                                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `margin-left` / `margin-right`                     | `margin-inline-start` / `margin-inline-end` (or `margin-inline: s e`)                                      |
| `padding-left` / `padding-right`                   | `padding-inline-start` / `padding-inline-end`                                                              |
| `border-left*` / `border-right*`                   | `border-inline-start*` / `border-inline-end*`                                                              |
| `border-top-left-radius` … (four physical corners) | `border-start-start-radius`, `border-start-end-radius`, `border-end-start-radius`, `border-end-end-radius` |
| positioned `left` / `right`                        | `inset-inline-start` / `inset-inline-end` (`inset-inline: 0` for a pair)                                   |
| `text-align: left` / `right`                       | `text-align: start` / `end`                                                                                |
| `float` / `clear: left` / `right`                  | `inline-start` / `inline-end`                                                                              |
| `margin: a b c d` / `padding: a b c d` (b ≠ d)¹    | `margin-block: a c; margin-inline: d b` (inline shorthand is start, end)                                   |

¹ Lint only sees longhands, so an asymmetric four-value shorthand (and a `border-radius` with unequal left/right corners) passes. Convert these by hand.

Flexbox, Grid, `gap`, `justify-content: flex-start/flex-end`, `order` and `::before`/`::after` ordering already follow direction. `inset: 0`, `left: 0; right: 0`, `margin: 0 auto`, `text-align: center` and symmetric radii are direction-neutral.

### What does not mirror by itself

- **Transforms** — `translateX()`, `rotate()` and `scaleX()` are physical. Multiply an inline offset by the token: `translateX(calc(var(--gl-dir) * 1.2rem))`; keyframes do the same. In `packages/**` use a `:dir(rtl)` rule instead: those components also render in hosts that do not load `tokens.scss`, and inside LTR islands. `transform-origin` with a physical `left`/`right` keyword needs a `:dir(rtl)` override.
- **Centring pairs** — `inset-inline-start: 50%` must be paired with `translateX(calc(var(--gl-dir) * -50%))`. A bare `translateX(-50%)` shifts the element a full width off-centre under RTL.
- **Gradients and `background-position`** — add a `:dir(rtl)` override when the direction carries meaning (a scroll-edge fade, a progress fill). Elevation shadows and decorative washes stay as they are.
- **Icons** — directional codicons and glicons (`chevron-*`, `arrow-*`, `layout-sidebar-*`, `indent`, `send`, `reply`, `link-external`, …) mirror centrally in `code-icon`. Do not add per-site flips. A site that must show a physical glyph sets `flip="inline"` on the icon, which cancels the mirror. If an outer rule sets `transform` on a `code-icon` host that shows one of these icons, it overrides the mirror; compose `rotateY(180deg)` under `:dir(rtl)` there or stop transforming in that state.
- **Overlay placement** — Floating UI resolves `top-start`, `bottom-end` and the like against the computed direction. Bare `left` / `right` are physical. When the intent is "beside the trigger, toward the start/end", use `gl-tooltip` / `gl-popover`'s logical `inline-start`, `inline-end` and their `-start` / `-end` alignments, also inside `flip-fallback-placements`. Use bare `left` / `right` only for a real screen edge.
- **JS geometry** — `getBoundingClientRect().left`, `clientX` and `offsetLeft` are physical, and `scrollLeft` runs from `0` at the inline start into negative values under RTL. Branch with `isRtl(el)` from `@gitlens/utils/dom.js`, passing the element whose direction matters. In a horizontal toolbar, tablist or radiogroup, `ArrowRight` moves to the previous item and `ArrowLeft` to the next; in a tree, `ArrowLeft` expands and `ArrowRight` collapses. Caret keys inside inputs never swap. JS style objects and `styleMap`s are invisible to lint: use `insetInlineStart`, `marginInlineStart` and friends.

### Direction selectors

Use `:dir(rtl)` on shadow descendants, `:host(:dir(rtl))` on a host and `:root:dir(rtl)` (or `:dir(rtl)`) in light-DOM SCSS. A host-conditional compound nests inside the argument: `:host(:dir(rtl):is([a], [b]))`, never `:host(:dir(rtl)):is(…)`, which parses but never matches. `[dir=rtl]` cannot work in a shadow root (the attribute is on `<html>`, outside every shadow tree) and `:host-context()` is deprecated and absent in Firefox. `:dir()` follows the `dir` attribute chain, not a CSS `direction:` declaration.

### Text that keeps its own direction

- `dir="auto"` on user-authored text: branch, ref and tag names, file paths, repository and worktree names, commit subjects and bodies, PR and issue titles and bodies, author names, AI output. `auto` resolves to LTR for Latin text like `ltr` does and to the author's direction for Arabic or Hebrew, and it isolates the run.
- `dir="ltr"` on machine text: SHAs, URLs, `<code>` and `<pre>`, diff hunks, command lines, key-chord labels, config keys, emails, ISO timestamps.
- A `dir` attribute sets the element's own direction, so the element's own logical margins, paddings, borders and insets resolve against the text, not the UI. Put `dir` on an inner element that carries only the text, or keep that element's spacing on a parent or sibling.
- `gl-markdown` follows the UI's direction by default. Add `auto-direction` only where the whole block is text someone wrote (a commit message, a PR body, AI output); a template that merely starts with a name (a hover, a tooltip) must not flip with it.
- `dir="auto"` reads the element's own light-DOM text. On a custom-element host or a wrapper around one it finds none and resolves to LTR; let the component that renders the text set it.
- `<input>` and `<textarea>` take no `dir` attribute for the same reason: the icon-clearing padding would land on the wrong side. Use `unicode-bidi: plaintext` in the control's CSS (and on any overlay that mirrors its text) so the content picks the paragraph direction. The exception is a control whose value must stay LTR whatever it starts with (a URL, a regex, a format string): it keeps `dir="ltr"`, and if it has asymmetric inline padding or in-field controls it needs a `:host(:dir(rtl))` rule that swaps that padding.
- Two Latin runs in an RTL row merge into one bidi run and keep physical order. Give each label/description slot its own `unicode-bidi: isolate` or `dir` attribute.
- Put `dir` on the element that overflows so `text-overflow: ellipsis` lands on the right side, and pair it with `text-align: start`.
- Never put bidi control characters in strings; they leak into copied text.

### LTR islands

Some surfaces are tied to screen geometry and stay physical inside: the Commit Graph engine (pinned `dir="ltr"` by the graph app, except its overview bar), the timeline chart and the minimap time axis, the treemap, and the settings preview mocks. Chrome around them (toolbars, legends, headers) mirrors.

`--gl-dir` is set on `:root` and inherits, so it is still `-1` inside an island. An element pinned `dir="ltr"` resets it (`--gl-dir: 1`) so token-driven offsets inside follow the island.

### When physical is right

Use a physical property only when the value is tied to screen geometry or glyph artwork rather than reading order, such as a chart axis or a popover resize grip. Keep the declaration and opt out on the line above with a reason:

```css
/* stylelint-disable-next-line property-disallowed-list -- minimap time axis is chart geometry, not reading order */
left: 0;
```

In SCSS use `// stylelint-disable-next-line …`. For `text-align`, `float` and `clear` the rule is `declaration-property-value-disallowed-list`. The Commit Graph engine package is exempt from these two rules except `overviewBar.css.ts`; its `--gl-shadow-*` guard still applies.

### Testing

A webview is RTL only when VS Code resolves an RTL display language (`env.language` falls back to `en` without an installed language pack) and `l10n/bundle.l10n.<locale>.json` exists for it. To look at a layout by hand, set `dir="rtl"` on `<html>` in the webview's DevTools. `tests/e2e/specs/rtl.test.ts` launches VS Code under an offline Hebrew fixture pack and checks the emitted direction, the engine island and a few mirrored landmarks; it skips itself until a Hebrew catalog is in `l10n/`.

## Quick guardrails

- **Radius/spacing/motion:** use the `--gl-radius-*` / `--gl-space-*` / `--gl-duration-*` scales. A hard-coded value in neighboring code is debt, not a value to match.
- **Custom colors:** derive from `--vscode-*` (`color-mix()` / relative color) — don't hardcode hex.
- **z-index past ~100:** tier token, `isolation: isolate`, or top layer — not a bigger number.
- **Shadows:** never apply `--gl-shadow-*` raw — use the `elevated-surface` helper so the high-contrast border comes with it.
- **Direction:** logical properties for anything on the inline axis — see [RTL](#rtl).
- **Prefixes:** `--vscode-*` used directly; `--gk-*` is deprecated.
