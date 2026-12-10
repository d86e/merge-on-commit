# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Documentation

- README (en + zh): add "Why not AST merge (yet)" / "为什么暂不做 AST merge" — a correct AST merge is research-grade, hides semantic errors behind plausible-looking commits, and costs a parser/printer per language plus hook latency and a large dependency; the tool therefore stays at mechanical recovery (import unions, one re-normalization pass with the repository's own formatter, the layered merge train, and conflict markers), and the section will be re-checked when a semantic merge has a staged design.

### Published

- npm: `merge-on-commit@2.1.0` on 2026-12-07.

## [2.2.4] - 2026-12-11

### Fixed

- The dirty gate now has an explicit inspection policy: it blocks only leftover conflict markers
  and untracked junk, and never looks inside tool/host state directories (.hive, .claude, .codex,
  .dsh, .zsh, .agents, .cursor, .vscode, .idea). Their files may contain arbitrary bytes and must
  not be able to stall every agent's commit. MOC_CHECK_IGNORE extends the never-inspected paths.

## [2.2.3] - 2026-12-11

### Fixed

- The dirty gate no longer inspects .hive/**: Hive's own state (lessons quoting conflict markers,
  generated run files) must never stall every agent's commit. Conflict markers outside .hive
  still refuse the commit, and junk checks skip untracked .hive paths too.

## [2.2.2] - 2026-12-11

### Fixed

- Re-apply the 2.2.1 dirty-gate fix that was lost in its release commit: trailing whitespace is
  advisory; only leftover conflict markers refuse a commit. A new project's first baseline
  commit (user docs, generated lesson frontmatter) must never be blocked.

## [2.2.1] - 2026-12-10

### Fixed

- The pre-commit dirty gate no longer refuses commits for trailing whitespace. It blocks only
  leftover conflict markers; whitespace is advisory. A fresh project's first baseline commit
  (generated lessons, user docs with trailing spaces) could otherwise never be created, which
  made Hive unusable on a new repository.

## [2.2.0] - 2026-12-08

### Added

- **Pre-commit dirty check at the very start of the hook, before the three-way merge.**
  `git diff --cached --check` refuses staged trailing whitespace, conflict markers and
  other whitespace errors (exit 1) and prints git's raw report plus the affected files.
  Untracked, non-ignored junk is listed and refused too: `*.log`, `*.tmp`, `temp.*`,
  `test.log`, `temp.json`, `*.orig`, `*.rej`, `*.bak`, `.DS_Store`.
- `MOC_JUNK_ALLOW` lists exceptions (comma-separated patterns or a JSON array, globs
  allowed); `MOC_CHECK_DISABLE=1` disables the whole gate; internal errors fail open.
- `src/dirty.js`: the dependency-free matcher, both checks and the stderr report.

### Changed

- README (English and 简体中文) documents the dirty check, its escape hatches and the hook
  order: dirty check → three-way merge → mechanical recovery.
- The re-normalization tests stage intentionally dirty whitespace, so they disable the
  dirty gate; the gate itself is covered by the new tests.

### Tests

- Nine new dirty-check tests: staged conflict markers, trailing whitespace, a clean
  pass, untracked junk paths, ignored junk, `MOC_JUNK_ALLOW` exceptions,
  `MOC_CHECK_DISABLE=1`, default-pattern matching, and fail-open on an internal error.
### Published

- npm: `merge-on-commit@2.2.0` on 2026-12-08.

## [2.1.0] - 2026-12-07

### Added

- **Layered merge train.** `moc train` now defaults to `--layer module`: with a pnpm
  workspace (`pnpm-workspace.yaml` plus package names) consecutive commits touching the
  same package form one batch. The batch is cherry-picked first, then only its packages
  are tested (`pnpm --filter <pkg>... test`), and the whole batch lands or is rolled
  back as a unit — a failing batch no longer ejects commits from other packages. The
  report is grouped per batch with package names, the last failing commit and
  `merged N batches, ejected M batches, skipped K batches`.
- `--layer auto|module|commit`: `auto` picks module when a usable workspace exists;
  `commit` keeps the original per-commit behavior; `module` without a usable workspace
  falls back to commit with a report note.
- Cross-package commits are handled conservatively as their own batch testing every
  touched package; commits outside every package become a `(root)` batch whose tests
  are reported as `skipped: no workspace package`.
- `src/workspace.js`: a dependency-free pnpm-workspace.yaml reader (packages list),
  workspace glob expansion, changed-path to package mapping and module grouping.

### Changed

- README (English and 简体中文) documents the layered merge train: validation happens
  one module at a time, and a failure is confined to that layer.
## [2.0.4] - 2026-12-07

### Documentation

- README documents mechanical conflict recovery as an upgrade from a direct three-way
  merge: the hook first retries with import/require unions and formatter
  re-normalization, and only falls back to the original markers when that fails.
- The merge-train section restates what `moc train` does and its limits (test command,
  ejected commits, cleanup); no code or behavior change in this release.
### Published

- npm: `merge-on-commit@2.0.4` on 2026-12-07.

## [2.0.3] - 2026-12-07

### Added

- **Mechanical conflict recovery in the pre-commit hook.** A conflicted three-way
  merge is retried once on the conflicted paths: import/require-only hunks become a
  deduplicated union (comments kept, stable order, nothing deleted), files are
  re-normalized with the repository formatter or conservative whitespace rules, then
  merged again with `git merge-file`. Bounded (5s per file, 15s per pass), fail-open,
  `MOC_RENORMALIZE_DISABLE=1` opts out, no dependency added.
- **`moc train --onto <ref> --range <a..b> [--test <cmd>]`** (alias `moc merge-train`):
  replays a commit range in a temporary worktree, runs affected tests after each
  commit, ejects conflicting or failing commits and continues, then fast-forwards what
  passed. Reports merged/ejected/skipped with reasons and always cleans up.
- README (English and 简体中文) documents both behaviors and their limits.

### Tests

- 35 tests pass, including the merge train smoke and conflict-recovery cases.
### Published

- npm: `merge-on-commit@2.0.3` on 2026-12-07.

## [1.1.0] - 2026-12-07

### Added

- Mechanical conflict recovery in the pre-commit hook. A conflicted three-way merge is
  retried once, only on the conflicted paths: import/require-only conflict hunks are
  replaced by a deduplicated union (comments kept, stable order, nothing deleted), and
  base/ours/theirs are re-normalized with the repository's own formatter (prettier or
  eslint config plus a locally installed binary) or with conservative whitespace
  normalization, then merged again with `git merge-file`. Budget: 5 s per file, 15 s
  per pass; failures and timeouts fail open (the original markers are committed).
  `MOC_RENORMALIZE_DISABLE=1` opts out. No dependency is added.
- `moc train --onto <ref> --range <a..b> [--test <cmd>]` (alias `moc merge-train`):
  replay a commit range onto a local branch in a temporary worktree, run the affected
  tests after each commit (`pnpm --filter "...[<parent>]" test` by default, `--test`
  override, explicit `tests: skipped: pnpm not found` when pnpm is unavailable), eject
  commits that conflict or fail their tests and continue, then fast-forward what
  passed. The report lists `merged` / `ejected` / `skipped` with reasons and a
  `merged N, ejected M, skipped K` summary; the temporary worktree and hooks directory
  are always removed and no cherry-pick state is left behind.

### Changed

- README (English and 简体中文) documents automatic conflict recovery and the merge
  train, including their limits.
- New source modules: `src/run.js`, `src/format.js`, `src/imports.js`,
  `src/renormalize.js`, `src/train.js`.
- Test repositories are created on branch `main`.
### Published

- npm: `merge-on-commit@1.1.0` on 2026-12-07.

## [1.0.30] - 2026-12-04

### Documentation

- README and CHANGELOG aligned with the current hook behavior (runtime CLI resolution,
  portable config).

### Published

- npm: `merge-on-commit@1.0.30` on 2026-12-04.

## [1.0.29] - 2026-12-04

### Documentation

- Explain why concurrent writers pay off now that hive-consensus announces scope paths
  instead of holding them exclusively: merge-on-commit is what makes the overlap safe.

### Published

- npm: `merge-on-commit@1.0.29` on 2026-12-04.

## [1.0.28] - 2026-12-04

### Fixed

- The generated `pre-commit` and `prepare-commit-msg` hooks no longer pin the node
  binary and checkout that ran `init`. They resolve `moc` when they run: the
  repository's `node_modules/.bin/moc` first, then `moc` on `PATH`, then
  `npx --yes merge-on-commit@latest`; when nothing resolves they print one line and let
  the commit through. The replaced hook is still chained first, by basename, so the order
  is unchanged.
- `moc init` now writes a portable `.git/merge-on-commit/config.json`
  (schemaVersion, tool, version, installedAt) instead of recording the node binary,
  the checkout and the absolute hooks directory. Legacy files are migrated on the next
  `init`, keeping `installedAt`. `moc init --pin` is the explicit opt-in for a
  machine-only hooks path; `moc doctor` reports legacy files and missing pinned paths.

### Changed

- `moc doctor` derives the hooks directory from the config pin, `core.hooksPath` or
  git's default instead of trusting a recorded absolute path.

### Published

- npm: `merge-on-commit@1.0.28` on 2026-12-04.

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

[1.0.29]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.29
[1.0.28]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.28
[1.0.27]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.27
[1.0.26]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.26
[1.0.25]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.25
[1.0.24]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.24
[1.0.23]: https://github.com/d86e/merge-on-commit/releases/tag/v1.0.23
