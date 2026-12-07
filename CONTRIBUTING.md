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
2. Commit and push to main: the version change makes `.github/workflows/publish.yml` run
   the tests and call `npm publish --provenance` for that version. A version that is
   already on npm is skipped, so the run stays green.
3. Optionally tag and push the release: `git tag -a v<version> -m "v<version>" && git push origin v<version>`.
   A `v*` tag push triggers the same workflow and is a no-op for an already-published
   version. A GitHub release is release notes only; it no longer triggers a publish.

The workflow requires `id-token: write` and a trusted publisher configured on npmjs.com
(package settings -> Trusted publishing -> GitHub Actions -> repository `d86e/merge-on-commit`,
workflow `publish.yml`). Without that configuration the publish step fails; nothing is released.

## Reporting bugs

Use the issue template and include:

- `node -v`, `git --version`, `moc doctor` output
- the two commands that produced the stale commit
- whether a pre-existing hook was installed (the tool chains it)
