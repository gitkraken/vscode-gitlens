# Change Log

All notable changes to `@gitkraken/commit-graph` and `@gitkraken/commit-graph-ui` will be documented in this file. The two packages always release together at the same version.

The format is based on [Keep a Changelog](http://keepachangelog.com/) and this project adheres to [Semantic Versioning](http://semver.org/).

## [Unreleased]

### Added

- `gl-graph-overview-bar` follows a right-to-left `dir` &mdash; its pills, edge fades, wheel pan and arrow keys mirror; the graph itself still expects `dir="ltr"`
- `--gl-graph-on-selection-foreground` and `--gl-graph-on-selection-inactive-foreground` for drawing a selected row's text and icons in one colour, when the usual text and lane colours aren't readable on the selection; both are unset by default

### Changed

- `themes/vscode.css` colours the keycaps in tooltips from VS Code's keybinding label colours

### Fixed

- A tooltip that's already open updates in place when its text changes, such as a branch's ahead and behind counts after a fetch, without closing or moving, and closes if its element is replaced ([#6573](https://github.com/gitkraken/vscode-gitlens/issues/6573))
- The lane fold chevron's tooltip, `aria-label` and accessible description say "1 commit", not "1 commits", for a lane with one commit ([#6572](https://github.com/gitkraken/vscode-gitlens/issues/6572))

## [0.5.6] - 2026-12-05

### Added

- `--gl-graph-tooltip-key-border`, `--gl-graph-tooltip-key-background`, `--gl-graph-tooltip-key-foreground` and `--gl-graph-tooltip-key-radius` for styling the keycap in a tooltip's second line

### Changed

- The tooltips on the Open All Changes row action and a lane's fold chevron show their Alt+click and Shift+click alternatives on a second, smaller line, with the key drawn as a keycap

## [0.5.5] - 2026-12-05

### Added

- `action` on associated items: the verb a click on the chip performs, shown as the first line of its hover card above the item's title

### Changed

- The tracking tooltips on a branch's upstream and local segments show the ahead and behind counts on a second, smaller line under the branch name

### Fixed

- A pull request or issue hover card without a title keeps its icon and number on one line
- Hovering an element again after its tooltip text changed, such as a branch's ahead and behind counts after a fetch, shows the new text instead of reopening the old tooltip

## [0.5.4] - 2026-12-04

### Fixed

- Resizing the graph across the width where it switches between its list and table layouts no longer raises a "ResizeObserver loop completed with undelivered notifications" error, which failed host test runs that treat page errors as failures

## [0.5.3] - 2026-12-04

### Fixed

- The published styles and templates no longer hold characters past U+00FF in Lit template text, which a host's ASCII-only minifier cannot escape; Kepler's production build rejected them

## [0.5.2] - 2026-12-04

### Changed

- `includeOnlyRefs` and `excludeRefs` are compared entry by entry, so a host that passes a new map with the same entries no longer makes the graph lay out every loaded row again

### Fixed

- A scroll that lands in the same frame as rows arriving above the view no longer counts the arrived rows as distance scrolled, which could switch the graph to placeholder rows as if it had jumped

## [0.5.1] - 2026-12-04

### Fixed

- Rows that arrive above a scrolled graph, and lanes that fold or unfold above it, no longer count as a scroll: keeping the view in place no longer restyles every rendered row twice, reveals the sticky timeline or dismisses an open hover card

## [0.5.0] - 2026-12-04

### Added

- Adds `placement: 'before'` for `author` row adornments (`RowAdornmentProvider.placement`), which draws the content ahead of the author; rows without it keep an equal-width slot so names line up, unless the provider's `reserveSlot()` returns false, and fitting the author column counts that slot; a profile with both a `before` and an `after` author provider raises the column's minimum width to 74px
- Adds `--gl-graph-overview-bar-selected-outline-width` and `--gl-graph-overview-bar-selected-outline-offset` to set the overview bar's selected-pill outline, which defaults to 2px drawn inside the pill as before

## [0.4.0] - 2026-12-03

### Added

- Adds an `author` zone for host row adornments (`RowAdornmentProvider.zone`), which draws a row's adornment after its author's name, and beside the avatar when the author column is collapsed; a profile that uses it raises the author column's minimum width from 34px to 54px

## [0.3.1] - 2026-12-03

### Fixed

- A row marker's band now ends at the row's dot when the graph's lanes are scrolled sideways, instead of running past it, and its hover zone no longer covers the dot, so pointing at the dot no longer expands the marker and a click on the dot reaches the dot again

## [0.3.0] - 2026-12-02

### Added

- Adds a cancelable `gl-graph-announce` event, with a `GraphAnnounceDetail` of `message` and `priority`, so a host can speak the graph's screen-reader announcements itself
- Adds a `label` property that sets the commit tree's accessible name
- Adds associated items to ref pills (`GraphRefMetadata.associated`, `AssociatedItemMetadata`) &mdash; a host's own item, such as a task, drawn and activated like the pull request and issue chips, with a codicon or SVG `GraphHostIcon`
- Adds `altKey`, `ctrlKey`, `metaKey` and `shiftKey` to `gl-graph-refdoubleclick`'s detail, so a host can tell a modified click (or Ctrl/Cmd+Enter on a chip) from a plain one
- Adds an `icon` to `OverviewBarItem`, drawn before the pill's label

### Changed

- `--gl-graph-header-height` no longer reaches the rows, so row content, `rowAdornments` included, can't read it
- The first time its lanes shift sideways, a graph adds a stylesheet to its document's (or shadow root's) `adoptedStyleSheets`, so host code that sets that list must add to it, not replace it

### Fixed

- A screen reader now reads why the graph is empty (still loading, no commits, no matching commits, or a failed load) when you land on it, and a failed load or a search filter that matches nothing is announced
- Retrying a failed load now moves focus to the commit tree instead of dropping it out of the graph
- Mounting a graph no longer restyles every row three extra times while it measures its scrollbar, header and viewport, and a later change to its header or viewport height no longer restyles the rows
- Scrolling the graph column sideways restyles only the lanes, dots and scrollbar instead of the whole graph, so a scroll frame takes about a fifth as long and fits in a 60 fps frame
- A graph no longer asks for one extra page of rows when a page lands within a quarter second of its last ask, which happened on most opens whose first rows didn't fill the view
- Double-clicking a pull request or issue chip now opens it once instead of twice, and no longer unpins the branch you pinned
- A ref pill's accessible name now includes the pull request and issue its chips show when they come from the paired upstream branch

## [0.2.1] - 2026-12-01

### Added

- Adds an `is-selected-continued` class to a selected row whose row above is also selected, so a host can style the seam between consecutive selected rows without a sibling selector

### Fixed

- Scrolling after a row has been selected no longer re-styles the graph for every row it adds, which made scrolling slow until a reload

## [0.2.0] - 2026-12-01

### Changed

- Changes `@gitkraken/commit-graph-ui` to position its tooltips and popovers with `@floating-ui/dom` instead of Web Awesome's popup &mdash; `@awesome.me/webawesome` is no longer a dependency ([#6326](https://github.com/gitkraken/vscode-gitlens/issues/6326))
- Changes the tooltip and popover custom properties from `--wa-tooltip-*` to `--gl-tooltip-*`, each now with a built-in default &mdash; a host that set the old names renames them ([#6326](https://github.com/gitkraken/vscode-gitlens/issues/6326))

### Fixed

- A jump to a commit that is interrupted by moving the graph elsewhere in the page now finishes once the graph is back in the page
- A scroll restore after a jump has landed is now applied instead of dropped, and `activeRevealSha` stops reporting a jump once it has landed
- A jump to a commit already in view now stops a jump still sliding toward another commit
- A scroll restore issued as the graph moves elsewhere in the page now lands on its commit in the new container

## [0.1.0] - 2026-11-25

### Added

- Initial release of the host-neutral commit graph engine (`@gitkraken/commit-graph`) and its Lit renderer (`@gitkraken/commit-graph-ui`)

[unreleased]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.6...HEAD
[0.5.6]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.5...gitkraken:releases/commit-graph/v0.5.6
[0.5.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.4...gitkraken:releases/commit-graph/v0.5.5
[0.5.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.3...gitkraken:releases/commit-graph/v0.5.4
[0.5.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.2...gitkraken:releases/commit-graph/v0.5.3
[0.5.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.1...gitkraken:releases/commit-graph/v0.5.2
[0.5.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.5.0...gitkraken:releases/commit-graph/v0.5.1
[0.5.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.4.0...gitkraken:releases/commit-graph/v0.5.0
[0.4.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.3.1...gitkraken:releases/commit-graph/v0.4.0
[0.3.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.3.0...gitkraken:releases/commit-graph/v0.3.1
[0.3.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.2.1...gitkraken:releases/commit-graph/v0.3.0
[0.2.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.2.0...gitkraken:releases/commit-graph/v0.2.1
[0.2.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.1.0...gitkraken:releases/commit-graph/v0.2.0
[0.1.0]: https://github.com/gitkraken/vscode-gitlens/releases/tag/releases/commit-graph/v0.1.0
