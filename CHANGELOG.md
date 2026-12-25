# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.1] - 2026-12-26

### Changed

- Switched workspace layout from eager creation to on-demand creation.
- Hardened symlink and dangling-link handling.
- Added atomic `sessions/index.json` writes with temporary-file cleanup.
- Added strict configuration validation and category-aware write suggestions.
- Added `docs/NEXT-SESSION.md` and expanded test coverage to 24 cases.
- Published under the npm package name `dsh-plugin-dsh-workspace-keeper`.

## [0.1.0] - 2026-12-24

### Added

- Shared and per-session workspace directory layout.
- Dynamic DSH system-prompt workspace guidance.
- Write guards for `write`, `edit`, and `apply_patch`.
- Session index creation and rebuilding.
- Realpath-based symlink escape protection.
- MIT license and GitHub Release package metadata.
