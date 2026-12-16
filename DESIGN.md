---
name: GitLens
description: Git tooling that lives inside VS Code and looks like VS Code made it.
---

# GitLens Design Brief

Read this before changing anything a user sees: a webview, a tree view, a quick pick, a hover, a status bar item, or a string. It says what to aim for and where the real values live. It does not repeat them.

## Overview

GitLens lives inside VS Code. It strives to look like VS Code as much as possible, in the user's own theme. The bar is **cohesive**: nothing should look like it came from a different app. The failure to avoid is a website inside an editor.

GitLens has two registers. **Working UI** is everything people use to get Git work done: the Commit Graph, Inspect, the rebase editor, views, quick picks. It follows VS Code strictly. **Marketing-like areas** are banners, plan gates, and welcome, setup and account content. They carry the GitKraken brand, with restraint. If you are unsure which you are in, you are in working UI.

GitLens's interpretations of, deviations from, and derivations of the VS Code theme are recorded as design tokens: contributed theme colors (`contributes.colors` in `package.json`) and `--gl-*` CSS custom properties. Outside of those, the target is how VS Code itself uses color, type and spacing. So, in order:

1. **A GitLens token exists:** use it.
2. **No token:** do what VS Code does.
3. **You don't know what VS Code does:** find out. VS Code documents this poorly, so read the VS Code source or inspect the running workbench (`/live-inspect`). Never guess a value.

A difference from VS Code that isn't in a token doesn't belong in a component. If something has to differ, add or extend a token, and say so.

**This system is newer than much of the code.** Where existing code hard-codes a value, that is debt, not precedent: don't copy it. In code you add or change, follow this brief. Don't migrate code you aren't otherwise touching.

### Where are you working?

| Where                                                                             | Color, type and spacing come from                               | Rules                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitLens webviews (`src/webviews/apps`)                                            | `--gl-*` tokens, then `--vscode-*` used directly                | Every section below applies. New code uses `--gl-color-*`, not the older `--color-*` names.                                                                                                                                                          |
| Shared packages (`packages/components`, `packages/plus/commit-graph-ui`)          | Host-neutral properties only                                    | **Never `--vscode-*`.** The only exception is `commit-graph-ui/src/themes/vscode.css`, the theme adapter. Literal defaults live only in the package's own token file.                                                                                |
| Native surfaces (tree views, quick picks, status bar, hovers, editor decorations) | VS Code draws them; GitLens supplies contributed colors by name | Only Voice, Components and the Do's and Don'ts apply. A color is a contributed theme color used by name (`ThemeColor`). Literal colors exist only where a user setting supplies them (the heatmap) or an image is generated (status icons, avatars). |

`commit-graph-ui` is published for other GitKraken products, so its custom property names are a contract, documented in its README. Adding, renaming or removing one is an API change: stop and flag it. A `--gl-*` token read inside the package needs a default in its `src/tokens.css`, because other hosts don't load GitLens's token sheet. `gl-tooltip` and `gl-popover` in `packages/components` still reference `--vscode-*`; that is known debt (#6662), so don't copy it.

## Colors

- Color belongs to the user's theme. Never write a hex in a component's CSS.
- Pick by role, not by look: surface, border, divider, feedback, action (`--gl-color-*`). The rules for adding one are at the top of `src/webviews/apps/shared/styles/colors.scss`.
- A color VS Code has no token for is derived from `--vscode-*` with `color-mix()` in `oklab`. A color GitLens owns outright (a graph lane, a pull request state) is a contributed theme color with defaults for dark, light and both high contrast kinds, so users and themes can override it.
- Feedback colors (info, warning, danger, success) carry that meaning, on a message, a badge or a button. They are never used for emphasis alone.
- Gradients and glows are used tastefully and intentionally, never as decoration. Today that means the brand gradient (`--gl-gradient-brand`) in marketing-like areas; the AI accent (`--gl-ai-accent-*`) on AI affordances; and functional effects such as scroll-edge fades, loading shimmers, sliders and charts. Reuse those. A new use needs a reason you can state, so ask first.
- State is never carried by color alone. Check every change in dark, light and high contrast themes.

## Typography

- The fonts are the user's: `--vscode-font-family` for UI and `--vscode-editor-font-family` for code. Don't introduce a font.
- Text sizes come from `--gl-font-*`: `base` (13px) for body text and controls, `md` (12px) and `sm` (11px) for secondary text and metadata, `lg` (14px) for one emphasized headline, including an empty state's. `micro` (10px) is the smallest size allowed and is for badge counts only. `xl` (18px) is for the title of a page, a settings section or a feature gate; drop it to `lg` at side bar width. `2xl` (26px) has no use yet: ask before adding one.
- Size an icon with `--code-icon-size`, never with a text size.
- Weight is regular or semibold (`--gl-font-weight-*`). 500 and 700 are also in use and stay literal; don't add others.
- Headers that imitate VS Code's view headers take their casing from `--gl-view-header-text-transform`. Never hard-code uppercase.

## Layout

- Spacing (gap, padding, margin) comes from `--gl-space-*` (the name is the pixel value; `1rem = 10px` in GitLens webviews). If a value isn't on the scale, use the nearest step.
- Match VS Code's density. The same webview can sit in an editor tab, the panel or the side bar, so make it work at side bar width (about 300px) first.
- Use logical properties (`inline-start`, not `left`) so layouts mirror for right-to-left languages.

## Elevation & Depth

- Flat by default. Hierarchy comes from the theme's surfaces and dividers.
- A shadow marks a surface that sits above others: a sticky bar, a popover, a sheet, a dialog, a tooltip. Pick the tier by name (`--gl-z-popover` pairs with `--gl-shadow-popover`) and apply it through the `elevated-surface` helper, never raw. In high contrast themes a border replaces the shadow.

## Shapes

- Corner radius comes from `--gl-radius-*`, which follows VS Code's own: `sm` for controls, `md` for cards, `lg` for panels and popovers, `circle` for pills. A true circle is `50%`.

## Motion & Micro-interaction

- Transitions use `--gl-duration-*` (`medium` by default, `x-fast` for hover and focus) and `--gl-ease-*`. Long-running effects (spinners, shimmers, loaders) keep their own timing.
- Honor `prefers-reduced-motion`. A state must stay recognizable without the animation.
- Anything that takes longer than about 200ms shows progress.

## Voice & Content Strategy

- These rules apply to strings you add or reword. Don't edit an existing string only to make it conform: its text is its translation key in every shipped locale.
- Follow VS Code's casing: Title Case for command titles, menu items and buttons; sentence case for descriptions and messages.
- A label says what happens: "Create Branch", not "OK". An action that asks for more input, and work in progress, end in `...` (three periods, never `…`).
- An error says what failed and what to do next, and opens with "Unable to". Any detail taken from a caught error comes from `getPresentableErrorMessage(ex)`, never `ex.message`.
- A single-sentence message has no final period. Two or more sentences each get one.
- No "Please" in a prompt or placeholder ("Provide a new message"). Keep it when asking the user to do something after a failure ("Please try again").
- Use Git's terms and the words users already use. No internal names.
- Plain and confident. Marketing words such as "supercharge" are largely avoided, even in marketing-like areas, and never appear in working UI. No emoji. Exclamation marks are rare: a destructive warning, a promotion in a marketing-like area, or a small moment of completion ("Copied!").
- An empty state says what to do next. A disabled control says why.
- Every user-facing string goes through `l10n.t()`; see `docs/localization.md`.

## Components

- Reuse before you build. Shared components are in `src/webviews/apps/shared/components` and `packages/components`.
- Buttons are `gl-button`. The default appearance is the primary action: at most one per surface. Other actions take another appearance, such as `secondary`, `toolbar` or `link`.
- Icons come through `code-icon`: a codicon first, a GitLens icon (`gl-*`) only when no codicon carries the meaning. In a toolbar or a row, a control whose glyph VS Code users already know (sync, push, force push) stays icon-only; its name goes in the tooltip and the accessible name.
- A card (`gl-card`) is for a separate thing the user can act on. A section of text is not a card.
- Tooltips and popovers are `gl-tooltip` and `gl-popover`, and appear on keyboard focus as well as hover.
- Every control is reachable and usable by keyboard, with a visible focus indicator; see `docs/accessibility.md`.

## Do's and Don'ts

- Do look up what VS Code does before inventing something.
- Do reuse a token or a component before adding one. If you need a new token or a new step on a scale, ask first.
- Do check dark, light and high contrast themes, and the narrow side bar.
- Don't hard-code a value that has a token: a color, text size, spacing value, radius or transition duration.
- Don't copy an older pattern from the code around you because it is there.
- Don't add a gradient or glow as decoration. Each one has a job; see Colors.
- Don't use `--vscode-*` in `packages/components` or `packages/plus/commit-graph-ui`.

Values live in `src/webviews/apps/shared/styles/tokens.scss` and `colors.scss`. How they work is explained in `docs/webview-styling.md`.
