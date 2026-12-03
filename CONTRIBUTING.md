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

## Releasing

Publishing runs from CI with [npm trusted publishing](https://docs.npmjs.com/trusted-publishers):
no tokens, no 2FA prompts, a signed provenance attestation per release.

1. Bump `version` in `package.json` and add a `CHANGELOG.md` entry.
2. Commit, then `git tag -a v<version> -m "v<version>" && git push origin main v<version>`.
3. Publish a GitHub release for that tag. `.github/workflows/publish.yml` picks it up,
   verifies that the tag matches `package.json`, runs the tests and calls `npm publish --provenance`.

The workflow requires `id-token: write` and a trusted publisher configured on npmjs.com
(package settings -> Trusted publishing -> GitHub Actions -> repository `d86e/merge-on-commit`,
workflow `publish.yml`). Without that configuration the publish step fails; nothing is released.

## Reporting bugs

Use the issue template and include:

- `node -v`, `git --version`, `moc doctor` output
- the two commands that produced the stale commit
- whether a pre-existing hook was installed (the tool chains it)
