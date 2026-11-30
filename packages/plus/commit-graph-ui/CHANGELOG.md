# Change Log

All notable changes to `@gitkraken/commit-graph` and `@gitkraken/commit-graph-ui` will be documented in this file. The two packages always release together at the same version.

The format is based on [Keep a Changelog](http://keepachangelog.com/) and this project adheres to [Semantic Versioning](http://semver.org/).

## [Unreleased]

### Changed

- Changes `@gitkraken/commit-graph-ui` to position its tooltips and popovers with `@floating-ui/dom` instead of Web Awesome's popup &mdash; `@awesome.me/webawesome` is no longer a dependency ([#6326](https://github.com/gitkraken/vscode-gitlens/issues/6326))
- Changes the tooltip and popover custom properties from `--wa-tooltip-*` to `--gl-tooltip-*`, each now with a built-in default &mdash; a host that set the old names renames them ([#6326](https://github.com/gitkraken/vscode-gitlens/issues/6326))

## [0.1.0] - 2026-11-25

### Added

- Initial release of the host-neutral commit graph engine (`@gitkraken/commit-graph`) and its Lit renderer (`@gitkraken/commit-graph-ui`)

[unreleased]: https://github.com/gitkraken/vscode-gitlens/compare/releases/commit-graph/v0.1.0...HEAD
[0.1.0]: https://github.com/gitkraken/vscode-gitlens/releases/tag/releases/commit-graph/v0.1.0
