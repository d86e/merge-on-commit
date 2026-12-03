# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.27] - 2026-12-03

### Added

- Releases publish from CI with npm trusted publishing (OIDC): no tokens, no 2FA
  prompts, and a signed provenance attestation on every tarball.

## [1.0.26] - 2026-12-03

### Changed

- README: language switcher (English / 简体中文) and CI, license and git-version badges.

## [1.0.25] - 2026-12-03

### Added

- First npm release: `npx merge-on-commit init` now works without cloning.

## [1.0.24] - 2026-12-03

### Fixed

- A commit that resolves a recorded conflict is never merged again. Previously the
  hook compared the resolved content against the marker version of HEAD and nested
  a second set of conflict markers into the file.
- The resolution commit now records `Resolve: <id>` automatically, so `moc status`
  shows the conflict as resolved without any manual trailer.

## [1.0.23] - 2026-12-03

### Added

- `pre-commit` hook: three-way merges staged content written from an older version.
- `prepare-commit-msg` hook: records `Merged-Stale` or `Merge-Conflict` trailers.
- Conflict commits: markers are committed instead of blocking the commit (jj-style).
- `moc commit`: commit objects without touching the index or the working tree;
  rebuilds and merges when `HEAD` moves underneath (compare-and-swap on `update-ref`).
- `moc init`: installs both hooks, chains any existing hook, and is idempotent.
- `moc status` (`--json`): lists recorded conflicts and whether they were resolved.
- `moc doctor`: checks node, git >= 2.40, hook installation and `core.hooksPath`.
- `MOC_DISABLE=1` to skip both hooks for a single command.

[1.0.27]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.27
[1.0.26]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.26
[1.0.25]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.25
[1.0.24]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.24
[1.0.23]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.23
