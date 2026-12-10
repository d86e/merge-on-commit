# merge-on-commit

**English** · [简体中文](README.zh-CN.md)

[![CI](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml/badge.svg)](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![git](https://img.shields.io/badge/git-%3E%3D2.40-orange.svg)](https://git-scm.com/)

**When several agents (or agents and humans) share one git checkout, git will not tell you that your commit is based on an old version. The later commit silently overwrites the earlier one — no error, no conflict, no warning.**

merge-on-commit is a git hook you install once. Before every `git commit` it first refuses a dirty commit (leftover conflict markers, or untracked junk — see [Pre-commit dirty check](#pre-commit-dirty-check)), then checks whether the staged content was written from an older version of the file. If it was, it three-way merges the two versions and commits the result. If the two versions genuinely conflict, it first retries the mechanical conflicts automatically (import union plus the repository's own formatter, see [Automatic recovery](#automatic-recovery-of-mechanical-conflicts)); what still conflicts is committed with markers and a `Merge-Conflict` id, and the committer resolves it — nobody is blocked.

No branches. No worktrees. No change to how anybody works.

> ~900 lines of core, zero dependencies, git >= 2.40

**Built for**

- teams running several agents against one repository
- agents and humans working in the same checkout
- projects where a background script (formatter, codegen, migration) edits files while people edit the same files

**Not built for**

- teams that already give every agent its own `git worktree` — you do not have this problem
- preventing two processes from writing the same file at the same moment — that is an operating-system concern; reconciling the writes happens at commit time

---

## The problem

```bash
# terminal A: starts editing index.js

# terminal B: edits the same file and commits
git commit -am "B: line 3"

# terminal A: commits the content it read before B committed
git commit -am "A: line 1"     # B's change is gone. No warning.
```

git only reports conflicts when you merge two lines of history. For "two writers sharing one working tree", it has no concept at all: the later commit carries the whole file as its author last read it.

## Why git cannot fix this by itself

- `git commit` packs the index. It does not know which version you started from, so it has nothing to compare against.
- The only moment git reports conflicts is merge or rebase — and both require you to fork first (a branch or a worktree).
- `git worktree` isolates directories, but every extra directory needs its own dependencies; for "I just want to work in this one directory" that is heavy.
- A hand-written script still has to answer "is my staged content stale?", which is what this tool does.

## What this does

| Situation | Behavior |
| --- | --- |
| Staged content is based on an old version, merge is clean | commits the three-way merge |
| Staged content is based on an old version, merge conflicts | retries mechanical conflicts (formatting / imports), then commits what still conflicts as markers with `Merge-Conflict: <id>` |
| Staged content is current | does nothing |

## Why concurrency pays off

**Two agents editing the same file at the same time is normal. It should not require taking turns.**

Without a merge at commit time, each agent reads the file, edits it and commits; the later commit silently overwrites whatever the earlier one wrote. No error, no conflict, no warning.

With merge-on-commit, when the second commit is based on an older version of the file, the pre-commit hook performs a three-way merge — `base` is the version both writers started from, `ours` is the staged content, `theirs` is the other agent's committed content — and commits the merged result. Changes each side made to different regions both survive.

If both sides changed the same region, the commit still lands; before writing markers the hook retries the conflicted paths once for mechanical recovery, so only hunks that remain conflict keep their markers and a `Merge-Conflict` id (see [Conflicts](#conflicts)). The markers look like this:

```
<<<<<<< HEAD
const timeout = 30;
=======
const timeout = 60;
>>>>>>> staged
```

To resolve, edit the file to keep the intended combination — usually both sides — remove the markers, `git add` and commit again. Nothing is silently dropped: the other side is either merged in or visible as markers.

## Why "three-way"

```
            base                the version both writers started from
          /      \
       ours       theirs        what each actually wrote
          \      /
          merged
```

With only the two finished files you can see that they differ, but not which lines each side touched — so you can only pick one and throw the other away. With the shared starting point you can compute `base -> ours` and `base -> theirs`:

- different regions changed: merge them (A changes line 1, B changes line 3, result has both)
- the same region changed: a real conflict, marked for a human or an agent

## 30-second demo

```bash
npx merge-on-commit init

# terminal A
vi index.js            # change line 1

# terminal B
vi index.js            # change line 3
git commit -am "agent: line 3"

# terminal A
git commit -am "human: line 1"   # both changes are in the commit
```

## Install

```bash
npx merge-on-commit init       # installs .git/hooks/{pre-commit,prepare-commit-msg}
npx merge-on-commit doctor     # check git version and hook state
```

Or install it globally:

```bash
npm install -g merge-on-commit
cd /path/to/repo && moc init
```

Without npm (straight from source):

```bash
git clone https://github.com/d86e/merge-on-commit
cd /path/to/repo && node /path/to/merge-on-commit/bin/moc.js init
```

An existing `pre-commit` or `prepare-commit-msg` hook is kept and chained automatically.

The installed hooks contain no machine paths. At commit time they resolve `moc` from the
repository's `node_modules/.bin` (a normal npm install), then `PATH`, then
`npx --yes merge-on-commit@latest`; when none of those resolves they print one line and
let the commit through. Nothing is pinned to the node binary or checkout that ran `init`.
`moc init --pin` is the only way to record an absolute hooks directory in
`.git/merge-on-commit/config.json` (that copy is then local to the machine); by default
the file holds just the tool name, version and install time.

## Agents: commit without touching the index or the working tree

A normal `git commit` can only commit what is on disk. An agent that edited a private copy, or that must not disturb a half-finished edit, needs to commit content that is not in the working tree. That is what `moc commit` does:

```bash
moc commit -m "agent: index.js" --set index.js=/tmp/agent-index.js
moc commit -m "fix" src/app.ts          # commits the working-tree version of src/app.ts
```

It writes objects, builds a tree from `HEAD`, and advances the branch with `update-ref <new> <old>` — the index, other staged paths, and every file on disk stay exactly as they were. If `HEAD` moved meanwhile, it merges instead of overwriting.

## How the merge base is found

The base is "the committed version the writer had in front of them", which nothing can observe directly. The hook reconstructs it from the file mtime: the version as of the last commit at or before the file was last written.

Two guards keep the guess on the safe side (an old base produces a visible conflict; a new base silently drops a change):

1. if that commit is `HEAD` itself, `HEAD` was already in place before the last write — step back one commit;
2. `moc commit --base <path>=<sha>` and the `bases.json` sidecar let callers pin an exact base.

This heuristic is the honest weak spot of the tool. See [Limits](#limits).

## Conflicts

Conflicts do not block a commit. The markers are committed, and the message records the id:

```
<<<<<<< HEAD
L3-agent
=======
L3-bash
>>>>>>> staged
```

```
Merge-Conflict: 6195547c6ba1
Conflicted-Paths: index.js
```

When the automatic retry resolves every conflicted path, no markers are written: the commit
records `Merged-Stale: <paths>` and there is nothing left for a human. When hunks still
conflict, the markers above are committed and whoever committed resolves them and commits
again. The hook notices that HEAD still carries markers, leaves the resolved content exactly as staged (never merging it again), and records `Resolve: 6195547c6ba1` in the new commit automatically. List what is still open:

```bash
moc status
moc status --json
```

### Automatic recovery of mechanical conflicts

This is the upgrade from a plain direct three-way merge: previously a conflicted file was
committed with markers straight away. Now the hook retries each conflicted path once before
writing markers, and only the paths that actually conflicted are considered:

1. **Import union.** A conflict hunk whose two sides are only single-line `import`,
   `export ... from` or `require` statements (comments and blank lines allowed) is
   replaced by the deduplicated union. Comments are kept, the order is stable (the
   current side first, then statements only the other side has) and nothing is ever
   deleted, so side-effect import order is preserved. A hunk containing any other code
   is left byte for byte.
2. **Re-normalize and merge again.** The three sides are formatted with the
   repository's own formatter when it is configured and installed
   (`.prettierrc*`, `prettier.config.*`, `package.json#prettier`, then
   `.eslintrc*`, `eslint.config.*`, `package.json#eslintConfig`), and the formatted
   base/ours/theirs are merged again with `git merge-file`. With no usable formatter
   the fallback is conservative whitespace normalization: CRLF/CR become LF (the
   original line ending is restored on write), trailing spaces are trimmed, and one
   final newline is kept.
3. Whatever still conflicts keeps its markers and is committed with `Merge-Conflict:`
   as before. When the retry recovers every conflicted path, the commit lands clean and
   records `Merged-Stale: <paths>` instead — no markers, no follow-up. A formatter
   error, crash or timeout fails open: the commit lands exactly as it would without the
   retry.

Limits: import unions are single-line only — a multi-line import is left for a human — and
a conflict hunk containing any other code is left byte for byte. Paths that merged cleanly
are never formatted or rewritten.

Budgets: 5 seconds per conflicted file and 15 seconds for the whole pass. No dependency
is added — a formatter is used only if the repository already installed it. Escape
hatch: `MOC_RENORMALIZE_DISABLE=1 git commit ...` commits the raw markers.

### Why not AST merge (yet)

Parsing both sides into syntax trees and printing a merged tree sounds like the natural next
step after mechanical recovery, but it is deliberately not what this hook does:

- **Research-grade.** A correct AST merge has to model every construct of every language,
  plus the generated code around it; the known approaches in this space are research
  prototypes, not a dependency to put behind `git commit`.
- **Silent semantic errors.** A syntax-valid tree can still drop a side effect or take one
  side's meaning, and the commit succeeds with plausible-looking wrong code. Conflict markers
  fail visibly, which is what a merge tool should do.
- **Language and format cost.** Every language, formatter and file type needs a parser and a
  printer; unsupported files need a fallback anyway, and a printer rewrites lines the writer
  never touched.
- **Dependency and hook-latency cost.** A parser is a large dependency for a tool that ships
  none today, and running it inside the pre-commit hook adds latency to every commit.

So the tool recovers only mechanical conflicts: import unions, one re-normalization pass with
the repository's own formatter, the layered merge train for landing a branch, and markers for
everything that still conflicts. A semantic merge needs its own staged design first; this
section will be re-checked when it lands.

## Pre-commit dirty check

Before the three-way merge touches anything, the hook refuses a commit that is already
dirty. Both checks are dependency-free and run in milliseconds:

1. Leftover conflict markers in staged files refuse the commit (exit 1) and stderr prints
   git's raw report and the affected files. Trailing whitespace is advisory only: real
   documentation often carries it, and a first baseline commit must never be blocked by it.
2. Untracked, non-ignored files that look like junk: `*.log`, `*.tmp`, `temp.*`,
   `test.log`, `temp.json`, `*.orig`, `*.rej`, `*.bak`, `.DS_Store`. They are listed and
   refuse the commit as well — a dirty working tree is not something the next agent
   should inherit.

**Never inspected** (neither check looks inside): `.hive/`, `.claude/`, `.codex/`,
`.dsh/`, `.zsh/`, `.agents/`, `.cursor/`, `.vscode/`, `.idea/`. These are tool and host
state directories: their files may contain arbitrary text (a lesson may quote conflict
markers) and must never be able to stall every agent's commit. Extend the list with
`MOC_CHECK_IGNORE="custom/**,**/*.snap"` (comma patterns or a JSON array).

Exceptions: `MOC_JUNK_ALLOW="keep.log,generated/*.log"` (comma list or a JSON array,
globs allowed), `MOC_CHECK_DISABLE=1` disables both checks. An internal error in the
check is fail-open: the commit continues to the merge step.

Order inside the hook: dirty check → three-way merge → mechanical recovery. When
hive-consensus is installed alongside, its optional task-scope enforcement is part of
the same pre-commit chain.

## Merge train

When a long-running branch has to land on a target that moved, `moc train` replays it
in a throwaway worktree, runs the affected tests, and fast-forwards only what passes.
The default layer is **module**: commits are validated and landed one pnpm workspace
package at a time (see [Layered merge train](#layered-merge-train-validate-one-module-at-a-time)).

```bash
moc train --onto main --range main..feature --test "pnpm --filter ...[HEAD] test"
moc train --onto main --range main..feature --layer module   # default when a workspace exists
# alias: moc merge-train ...
```

- The range is the usual git range (`<base>..<head>`); commits are replayed oldest
  first as cherry-picks in a temporary worktree, so the checkout you run the command
  from never enters a rebase or conflict state.
- With `--layer commit`, tests run after each commit: `pnpm --filter "...[<parent>]"
  test` (the parent is the commit the cherry-pick was based on, so the filter selects
  the packages the replayed commit affects). `--test "<command>"` overrides the
  command; it runs with `sh -c` inside the worktree. When `pnpm` is not available the
  tests are skipped and both the merged entries and the report say
  `tests: skipped: pnpm not found` — nothing is silently assumed to pass. The module
  layer runs one test command per batch instead (next section).
- With `--layer commit`, a commit that conflicts or whose tests fail is **ejected**: the
  worktree is reset to the previous state, nothing from that commit lands, the reason is
  reported, and the train continues with the next commit. Merge commits in the range
  are **skipped** with a reason. The module layer ejects and lands whole batches.
- Everything that passed accumulates in the worktree and is fast-forwarded onto the
  target branch at the end. If the target branch is checked out, the fast-forward runs
  in that worktree so its index and files follow; otherwise the ref is updated with an
  old-value compare-and-swap.
- The report lists what happened per commit (`--layer commit`) or per batch with the
  package names (`--layer module`), with regions for failures, then a summary and the
  fast-forward result. The exit code is 1 when anything was ejected, 0 otherwise.
- The temporary worktree and its temporary hooks directory are always removed, also on
  errors, and the main checkout is left exactly as it was on any failure (no
  `CHERRY_PICK_HEAD`, no half merge).

Limitations: `--onto` must name a local branch (only a branch can be fast-forwarded);
merge commits are not replayed; the test command gets the repository as-is (no
dependency install is attempted); the train only fast-forwards and never pushes.

### Layered merge train: validate one module at a time

The default layer is `module`: when the repository is a pnpm workspace
(`pnpm-workspace.yaml` plus each package's `package.json` name), commits are grouped
by workspace package before they are replayed.

- Consecutive commits that touch the same package form one batch. The whole batch is
  cherry-picked first, then only that package is tested with
  `pnpm --filter <pkg>... test` (the `...` suffix also covers its dependents). A
  passing batch lands as a unit; a failing batch is rolled back as a unit without
  touching the other batches, and the report names the batch package and the last
  failing commit. `--test "<command>"` overrides the per-batch command (it runs once
  per batch, inside the worktree).
- A commit that touches **several** packages is cross-package: it is handled
  conservatively as its own batch and every touched package is tested
  (`pnpm --filter a... --filter b... test`); it is never silently folded into one of
  the packages.
- A commit outside every workspace package (root README, shared config) becomes a
  `(root)` batch. It is replayed normally, but its tests are reported as
  `skipped: no workspace package` — no package test would be meaningful for it.
- `--layer auto` means "module when a usable workspace exists, commit otherwise";
  `--layer module` without a usable workspace falls back to `--layer commit` with a
  `note:` in the report; `--layer commit` is the original per-commit behavior.

```bash
moc train --onto main --range main..feature            # layer: module by default
moc train --onto main --range main..feature --layer commit   # one commit at a time
```

Result summaries are counted in batches (`merged N batches, ejected M batches, ...`)
and every line names the packages involved, so a failure is attributed to one layer
instead of the whole train.

## Limits

- **Automatic conflict recovery is best effort.** It only touches conflicted paths,
  uses a formatter only when the repository already installed one, and gives each file
  5s (15s total); anything it cannot resolve keeps the normal conflict markers.
- **Import unions are single-line only.** Multi-line imports (and any hunk containing
  other code) are left for a human. The union never deletes an import.
- **The merge train skips merge commits and only fast-forwards.** It is not a substitute
  for reviewing what the tests do not cover.
- **Module layering needs a pnpm workspace.** Mapping is by `pnpm-workspace.yaml` plus
  package names; without one the train falls back to `--layer commit`. A cross-package
  commit is its own batch, and a root-only batch reports its tests as skipped rather
  than running something meaningless.

- **Hooks can be bypassed.** IDE commits (libgit2), `git commit --no-verify` and a changed `core.hooksPath` never run them. Use `moc doctor` and the `status` command to audit.
- **The dirty gate is strict by default.** Untracked files matching the junk patterns must be removed, gitignored, or covered by `MOC_JUNK_ALLOW` before committing; `MOC_CHECK_DISABLE=1` is the escape hatch.
- **Deletes, renames and binary files are skipped.** They are left exactly as staged.
- **The working tree stays stale.** After a merge the commit is ahead of the file on disk; that is intentional (the tool never writes files another process may be editing). Run `git checkout -- <path>` when you are ready.
- **A shared working tree cannot isolate tests.** Two writers in one tree means tests see each other. Prefer a worktree for heavy test loops.
- **git >= 2.40** is required (`merge-tree --write-tree --merge-base`).

## FAQ

**How is this different from `git worktree`?**
worktree is space isolation: one directory per writer. This is time isolation: one directory, merged at commit time. Heavy tasks still deserve a worktree; small edits do not.

**How is this different from jj?**
jj gives every workspace its own directory and makes conflicts first-class. This keeps one directory and borrows only the conflict handling.

**Does it rewrite history?**

No. It decides the content of the commit being created. Nothing already committed is touched.

**Does it touch the working tree?**

Never from a hook or from `moc commit`. Only `git` itself moves files when you check out.

**What if two agents commit at the same time?**
`update-ref <new> <old>` is compare-and-swap, so the loser merges and retries; there is no
daemon and no coordination state to keep in sync.

## Development

```bash
git clone https://github.com/d86e/merge-on-commit
cd merge-on-commit
npm test          # node:test, no dependencies
```

Layout: `bin/moc.js` (CLI), `src/{git,repo,base,merge,commit,hooks,init,status,cli,run,dirty,format,imports,renormalize,train,workspace}.js`, `test/`.

## License

MIT
