# Contributing

## Ground rules

- Keep the tool dependency-free. Node built-ins and the `git` binary only.
- Never write to the working tree from a hook or from `moc commit`.
- Never block a commit on an internal error: fail open, print to stderr.
- Every behavior change needs a test in `test/`.

## Setup

```bash
git clone https://github.com/d86e/merge-on-commit
cd merge-on-commit
npm test
```

Node 20 or newer. git 2.40 or newer.

## Trying it by hand

```bash
bash scripts/demo.sh
```

The script builds a throwaway repository under the system temp directory, runs
an agent commit and a stale human commit, and prints the merged result.

## Pull requests

- One behavior per pull request.
- `npm test` must pass on Linux and macOS.
- Update `CHANGELOG.md` under an `Unreleased` heading.
- Describe what happens with concurrent commits if the change touches `commit.js`
  or the hooks.

## Reporting bugs

Use the issue template and include:

- `node -v`, `git --version`, `moc doctor` output
- the two commands that produced the stale commit
- whether a pre-existing hook was installed (the tool chains it)
