# merge-on-commit

**English** · [简体中文](README.zh-CN.md)

[![CI](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml/badge.svg)](https://github.com/d86e/merge-on-commit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![git](https://img.shields.io/badge/git-%3E%3D2.40-orange.svg)](https://git-scm.com/)

**When several agents (or agents and humans) share one git checkout, git will not tell you that your commit is based on an old version. The later commit silently overwrites the earlier one — no error, no conflict, no warning.**

merge-on-commit is a git hook you install once. Before every `git commit` it checks whether the staged content was written from an older version of the file. If it was, it three-way merges the two versions and commits the result. If the two versions genuinely conflict, it commits the conflict markers and lets the committer resolve them — nobody is blocked.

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
| Staged content is based on an old version, merge conflicts | commits the conflict markers, records `Merge-Conflict: <id>` in the message |
| Staged content is current | does nothing |

## Why concurrency pays off

**Two agents editing the same file at the same time is normal. It should not require taking turns.**

Without a merge at commit time, each agent reads the file, edits it and commits; the later commit silently overwrites whatever the earlier one wrote. No error, no conflict, no warning.

With merge-on-commit, when the second commit is based on an older version of the file, the pre-commit hook performs a three-way merge — `base` is the version both writers started from, `ours` is the staged content, `theirs` is the other agent's committed content — and commits the merged result. Changes each side made to different regions both survive.

If both sides changed the same region, the commit still lands, with the conflict markers preserved and the conflict id recorded in the message (see [Conflicts](#conflicts)). The markers look like this:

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

Whoever committed resolves it and commits again. The hook notices that HEAD still carries markers, leaves the resolved content exactly as staged (never merging it again), and records `Resolve: 6195547c6ba1` in the new commit automatically. List what is still open:

```bash
moc status
moc status --json
```

## Limits

- **Hooks can be bypassed.** IDE commits (libgit2), `git commit --no-verify` and a changed `core.hooksPath` never run them. Use `moc doctor` and the `status` command to audit.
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

Layout: `bin/moc.js` (CLI), `src/{git,repo,base,merge,commit,hooks,init,status,cli}.js`, `test/`.

## License

MIT
