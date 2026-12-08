---
name: demo-screenshots
description: Use when capturing GitLens screenshots meant for people outside the team — release notes, help center docs, product marketing — or when asked for "a screenshot for the docs/changelog/blog", "release-note images", or shots in the Lavender Contrast theme. Produces 2x PNG crops with optional highlight boxes via the vscode-inspector MCP. Not for debugging screenshots (use /live-inspect) and not for hero images (made by hand in Figma).
---

# /demo-screenshots — Publishable GitLens screenshots

Capture clean, consistent, 2x PNG crops of GitLens UI for release notes, help center docs and marketing, using the `vscode-inspector` MCP. Everything runs through inspector tool calls — never write a one-off Playwright driver.

**What this produces:** raw inline feature shots — a crop of the relevant region, optionally with highlight boxes, saved as PNG at device DPI.

**What it doesn't:** hero images (made by hand in Figma), and the release-note frame (the crop is composed onto a gradient backdrop with a rounded frame in Figma afterwards — see `_images/gl-18-0-review-mode.png` in gitlens-docs for the finished look).

## 1. Decide the destination and file names first

| Destination   | File name                       | Where it ends up                                                                 |
| ------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| Release notes | `gl-<major>-<minor>-<slug>.png` | Composed in Figma, then exported to gitlens-docs `_images/`                      |
| Help center   | `gl-<feature-slug>.png`         | gitlens-docs `_images/` (check for an existing name to replace before inventing) |
| Marketing     | Whatever the asset request says | Handed off as raw crops                                                          |

gitlens-docs pages reference images as:

```html
<img src="/wp-content/uploads/<file>" class="help-center-img img-bordered" alt="<what the image shows>" />
```

Always write `alt` text when you also draft the docs copy.

Save raw crops to the **primary** worktree's `.work/screenshots/<set>/` (e.g. `.work/screenshots/release-19-4/gl-19-4-branch-name-format.png`, `.work/screenshots/help-cloud-patches/…`), never into gitlens-docs directly — release-note files in `_images/` are the finished Figma composites, and a raw crop there would be mistaken for one. Get the primary path with `git worktree list | head -1`.

## 2. Pick or prepare a repo that sells the feature

The repo is part of the picture. Never shoot a working clone of a real project with internal history: unreleased branch names, internal commit messages, teammates' names and avatars, and absolute paths all leak into the UI.

Choose the repo per feature, by asking "what state does this screenshot need to show?":

- **An existing public repo** when the feature shines on real-looking history (Graph, blame, file history, Launchpad-ish lists). Clone it fresh into a short, neutral path (e.g. `/tmp/acme-web`) so only its public refs exist. Prefer a project with tidy conventional commits, several authors, a few branches and tags.
- **A small hand-built repo** when the feature needs a specific state — conflicts, worktrees, stashes, a long-lived branch, a pending rebase, working changes. Script it with plain `git` in a short neutral path: fictional authors with `@example.com` emails, realistic commit messages for one plausible app, `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE` relative to now so relative dates read "2 hours ago", and only the history the shot needs. Use a local bare repo as `origin` so nothing fetches from a provider.

Before capturing, read every visible field — commit messages, branch and tag names, author names, avatars, paths in titles/tooltips — and ask whether it could embarrass anyone or reveal anything internal.

Some states need a specific tree: e.g. _Working Changes_ Next Steps (Publish Repository, Add Remote) render only when there are **no** working changes.

## 3. Launch in the house theme at 2x

```
launch {
  vscode_path: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",   // macOS; auto-detect may fail
  workspace_path: "/tmp/acme-web",
  extensions: ["daylerees.rainglow"],
  settings: { "workbench.colorTheme": "Lavender Contrast (rainglow)" },
  device_scale_factor: 2,
  commands: ["gitlens.showGraph"],
  account: "pro"
}
```

- **Theme: Lavender Contrast (rainglow)** — from the Rainglow extension, which must be installed in your own VS Code (`code --install-extension daylerees.rainglow`). `extensions` copies it into the isolated session; launch fails up front if it isn't installed.
- **Confirm the theme applied.** The launch result has a `Theme:` line with the editor background; Lavender Contrast is `#080709` (list selection `#b657ff`). If it says `NOT applied`, `not verified` (usually a misspelt theme name or a missing `extensions` entry), `check failed`, or shows another color, don't capture — fix and relaunch.
- **`device_scale_factor: 2`** always. Without it a non-Retina display yields soft 1x images.
- **Window size:** `resize_window { width: 1280, height: 800 }` right after launch, for every shot in a set, so text and chrome sizes match across images (2560×1600 device px; this works even on a 1x 2560×1440 display at 2x). Crop down from there rather than changing the window. On headless Linux, also pass `screen_resolution: "2560x1600x24"` to `launch`; at the default Xvfb size the window can't reach 1280×800 at 2x, and a "clamped" note from `resize_window` means the set won't match.
- **Open the surface with `commands`.** Settings sections have anchors (`gitlens.showSettingsPage!integrations`, `!ai`, `!commit-graph`, …); sub-sections like Start Work need a click on the nav item after that. Close what isn't in the story: `workbench.action.closeSidebar`, `workbench.action.closePanel` (the Chat side bar is closed for you).
- **The window title shows the workspace folder name** — another reason for a short, neutral repo path.
- **Account state:** `account` at launch, or `set_account` afterwards. E.g. signed out with an active Commit Graph preview: `set_account { plan: "community", feature_preview_status: "active", feature_preview_seconds: 3600 }` — the default 60 seconds runs out mid-session.

## 4. Capture

The Start Work release shot (settings nav on the left, the setting called out):

```
screenshot {
  target: "webview", webview_url: "settings",
  clip: { x: 0, y: 0, width: 960, height: 380 },
  highlights: [{ selector: "gl-setting-control" }],
  clean: true,
  park_mouse: { x: 1100, y: 600 },
  save_path: "<primary>/.work/screenshots/release-19-4/gl-19-4-branch-name-format.png"
}
→ Saved …/gl-19-4-branch-name-format.png (1920x760 px)
```

- **Coordinates** are CSS px relative to the crop origin: the `selector` element if given, else the webview frame (`target: "webview"`), else the window. So `selector` alone crops exactly to an element; `selector` + `clip: { x: -24, y: -24, width: <w + 48>, height: <h + 48> }` pads around it.
- **Selectors** pierce open shadow roots (Playwright CSS), so a GitLens custom element tag like `gl-setting-control` works directly. Find one with `evaluate_in_webview` (walk up from a text label via `parentElement ?? getRootNode().host`) rather than guessing. The **first match wins**, so check the selector is unique in the visible section (the Start Work page has a single `gl-setting-control`); otherwise narrow it with an attribute or `:has-text("…")`.
- **Crops snap outward to whole CSS px**, so the PNG is exactly 2× the snapped rect — as long as the window zoom level is 0. Leave `window.zoomLevel` alone; any other zoom makes the scale fractional.
- **Crop to the region that tells the story**, not the whole window. Leave breathing room around the subject; a crop that ends exactly at a control's edge looks accidental.
- **Highlights** draw the house call-out (2px `#b78cff` stroke, rounded, soft glow) after capture; they never touch the app. Default padding is 12 CSS px around the target. The glow may bleed off the crop edge, but the stroke is kept inside — if the result says a highlight was clamped, widen the crop instead. Use at most one or two per shot; `highlight_color` exists for a non-Lavender theme, not for variety.
- **`clean: true`** blurs focus in every frame so focus rings and reopened dropdowns (e.g. the settings token field) don't show. It blurs the workbench too, so leave it off when the subject _is_ a quick pick, menu or popover — blurring dismisses them.
- **`park_mouse`** on empty space _inside_ the webview being shot. Hover tooltips leak absolute repo paths (e.g. hovering the Graph's WIP row), and moving the mouse to the title bar doesn't send `mouseleave` into a webview, so hover highlights stay.
- The result returns the saved path, its pixel size, and an inline preview. **Look at the preview every time** before moving on.

## 5. Review before handing off

For each saved file, check:

- [ ] Theme is Lavender Contrast (dark near-black background, lavender accents)
- [ ] Pixel size is 2× the CSS crop
- [ ] No focus rings, hover states, tooltips, or open menus that aren't part of the story
- [ ] No internal names, messages, emails, avatars or absolute paths
- [ ] No dev-build tells — the dev build reports the _previous_ version (e.g. `v19.3.0` in the Settings header); crop it out or bump the version before building
- [ ] Highlights frame the subject with even padding and no clamping note

Then list the files with their pixel sizes and destinations, and say which ones still need Figma composition (all release-note shots).

## 6. Teardown

`teardown` when done. Simulated accounts are dropped with the session.

## Related skills

- `/live-inspect` — the `vscode-inspector` tool reference this skill builds on.
- `/live-pair` — when the user wants to direct the shots interactively.
