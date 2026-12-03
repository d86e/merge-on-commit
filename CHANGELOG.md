# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.0.23]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.23
