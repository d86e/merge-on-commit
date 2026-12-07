import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectWorkspace, groupCommitsByModule, parseWorkspaceManifest } from "../src/workspace.js";
import { batchTestArgs } from "../src/train.js";
import { git, makeRepo, moc, write } from "./helpers.mjs";

function commitFiles(dir, files, message) {
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message]);
}

function makeWorkspace() {
  const dir = makeRepo();
  write(dir, "pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
  write(dir, "package.json", JSON.stringify({ name: "root", private: true }) + "\n");
  for (const name of ["pkg-a", "pkg-b"]) {
    write(
      dir,
      "packages/" + name + "/package.json",
      JSON.stringify({ name, version: "1.0.0", scripts: { test: "node -e \"process.exit(0)\"" } }) + "\n",
    );
  }
  commitFiles(dir, {}, "base");
  return dir;
}

function onTopic(dir) {
  git(dir, ["checkout", "-qb", "topic"]);
}

function onPath(command) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** PATH that still has git and the shell tools but no pnpm. */
function pathWithoutPnpm() {
  const gitPath = onPath("git");
  const pnpmPath = onPath("pnpm");
  const gitDir = gitPath ? path.dirname(gitPath) : "/usr/bin";
  if (pnpmPath && path.dirname(pnpmPath) === gitDir) {
    const stub = fs.mkdtempSync(path.join(os.tmpdir(), "moc-nopnpm-"));
    fs.symlinkSync(gitPath, path.join(stub, "git"));
    return [stub, "/usr/bin", "/bin"].join(path.delimiter);
  }
  const dirs = new Set([gitDir, "/usr/bin", "/bin", path.dirname(process.execPath)]);
  if (pnpmPath) dirs.delete(path.dirname(pnpmPath));
  return [...dirs].filter((dir) => dir && fs.existsSync(dir)).join(path.delimiter);
}

function rangeCommits(dir, range) {
  return git(dir, ["rev-list", "--reverse", range]).split("\n").filter(Boolean);
}

test("workspace manifests and module grouping are parsed without a yaml dependency", () => {
  assert.deepEqual(parseWorkspaceManifest("packages:\n  - 'packages/*'\n  - \"apps/*\"\ncatalog:\n  x: 1\n"), [
    "packages/*",
    "apps/*",
  ]);
  assert.deepEqual(parseWorkspaceManifest("packages: [a, b]\n"), ["a", "b"]);

  const dir = makeWorkspace();
  const repo = { top: dir };
  const workspace = detectWorkspace(repo);
  assert.equal(workspace.file, "pnpm-workspace.yaml");
  assert.deepEqual(workspace.packages.map((pkg) => pkg.name), ["pkg-a", "pkg-b"]);

  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-a/a2.txt": "a2\n" }, "a2");
  commitFiles(dir, { "packages/pkg-b/b1.txt": "b1\n" }, "b1");
  commitFiles(dir, { "packages/pkg-a/a3.txt": "a3\n" }, "a3");
  git(dir, ["checkout", "-q", "main"]);

  const grouped = groupCommitsByModule(repo, workspace, rangeCommits(dir, "main..topic"));
  assert.equal(grouped.batches.length, 3);
  assert.deepEqual(grouped.batches.map((batch) => batch.packages.map((pkg) => pkg.name)), [
    ["pkg-a"],
    ["pkg-b"],
    ["pkg-a"],
  ]);
  assert.deepEqual(grouped.batches.map((batch) => batch.commits.length), [2, 1, 1]);
  assert.equal(grouped.batches[0].index, 1);

  assert.deepEqual(batchTestArgs([{ name: "pkg-a" }, { name: "pkg-b" }]), [
    "--filter",
    "pkg-a...",
    "--filter",
    "pkg-b...",
    "test",
  ]);
});

test("each workspace module lands as its own batch", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-a/a2.txt": "a2\n" }, "a2");
  commitFiles(dir, { "packages/pkg-b/b1.txt": "b1\n" }, "b1");
  commitFiles(dir, { "packages/pkg-b/b2.txt": "b2\n" }, "b2");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\(layer: module, 2 batches\)/);
  assert.match(result.stdout, /batch 1  pkg-a  [0-9a-f]{8}, [0-9a-f]{8}/);
  assert.match(result.stdout, /batch 2  pkg-b  [0-9a-f]{8}, [0-9a-f]{8}/);
  assert.match(result.stdout, /merged 2 batches, ejected 0 batches, skipped 0 batches/);
  for (const file of ["a1", "a2", "b1", "b2"]) {
    const pkg = file.startsWith("a") ? "pkg-a" : "pkg-b";
    assert.equal(fs.existsSync(path.join(dir, "packages", pkg, file + ".txt")), true);
  }
  assert.equal(git(dir, ["worktree", "list", "--porcelain"]).split("\n").filter((line) => line.startsWith("worktree ")).length, 1);
});

test("a failing module batch is ejected without dragging the other batches down", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-b/bad.txt": "bad\n" }, "b-bad");
  commitFiles(dir, { "packages/pkg-a/a2.txt": "a2\n" }, "a2");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, [
    "train",
    "--onto",
    "main",
    "--range",
    "main..topic",
    "--test",
    "if [ -f packages/pkg-b/bad.txt ]; then exit 1; fi",
  ]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /merged\s+batch 1  pkg-a/);
  assert.match(result.stdout, /ejected batch 2  pkg-b  [0-9a-f]{8}  \(last failed commit [0-9a-f]{8}: tests failed\)/);
  assert.match(result.stdout, /merged\s+batch 3  pkg-a/);
  assert.match(result.stdout, /merged 2 batches, ejected 1 batches, skipped 0 batches/);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-a", "a1.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-a", "a2.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-b", "bad.txt")), false, "the failing batch must not land");
  assert.equal(git(dir, ["status", "--porcelain"]), "");
  assert.equal(fs.existsSync(path.join(dir, ".git", "CHERRY_PICK_HEAD")), false);
});

test("a commit touching several packages becomes its own conservative batch", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(
    dir,
    { "packages/pkg-a/shared-a.txt": "a\n", "packages/pkg-b/shared-b.txt": "b\n" },
    "cross-package",
  );
  commitFiles(dir, { "packages/pkg-a/after.txt": "after\n" }, "after");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /batch 1  pkg-a\+pkg-b  [0-9a-f]{8}/);
  assert.match(result.stdout, /batch 2  pkg-a  [0-9a-f]{8}/);
  assert.match(result.stdout, /merged 2 batches, ejected 0 batches/);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-a", "shared-a.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-b", "shared-b.txt")), true);
});

test("a commit outside every workspace package gets a root batch whose tests are skipped", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "README.md": "docs only\n" }, "docs");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /batch 1  \(root\)/);
  assert.match(result.stdout, /tests: skipped: no workspace package/);
  assert.match(result.stdout, /merged 1 batches, ejected 0 batches/);
});

function noWorkspaceRepo() {
  const dir = makeRepo();
  commitFiles(dir, { "base.txt": "base\n" }, "base");
  onTopic(dir);
  commitFiles(dir, { "one.txt": "one\n" }, "c1");
  commitFiles(dir, { "two.txt": "two\n" }, "c2");
  git(dir, ["checkout", "-q", "main"]);
  return dir;
}

test("without a pnpm workspace the module layer falls back to commit", () => {
  for (const args of [[], ["--layer", "module"], ["--layer", "auto"]]) {
    const dir = noWorkspaceRepo();
    const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true", ...args]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /note: no usable pnpm workspace found; falling back to --layer commit/);
    assert.match(result.stdout, /merged\s+[0-9a-f]{8} c1/);
    assert.match(result.stdout, /merged 2, ejected 0, skipped 0/);
    assert.doesNotMatch(result.stdout, /batch /);
  }
});

test("--layer commit keeps the per-commit behavior in a workspace", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-b/b1.txt": "b1\n" }, "b1");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true", "--layer", "commit"]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /layer: module/);
  assert.doesNotMatch(result.stdout, /batch /);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} a1/);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} b1/);
  assert.match(result.stdout, /merged 2, ejected 0, skipped 0/);
});

test("--layer auto selects module when a workspace exists", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-b/b1.txt": "b1\n" }, "b1");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true", "--layer", "auto"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\(layer: module, 2 batches\)/);
  assert.match(result.stdout, /merged 2 batches/);
});

test("module batches skip tests with a clear label when pnpm is missing", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  commitFiles(dir, { "packages/pkg-b/b1.txt": "b1\n" }, "b1");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic"], {
    env: { PATH: pathWithoutPnpm() },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /tests: skipped: pnpm not found/);
  assert.match(result.stdout, /merged 2 batches, ejected 0 batches/);
  assert.equal(fs.existsSync(path.join(dir, "packages", "pkg-a", "a1.txt")), true);
});

test("an invalid --layer is a usage error", () => {
  const dir = makeWorkspace();
  onTopic(dir);
  commitFiles(dir, { "packages/pkg-a/a1.txt": "a1\n" }, "a1");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--layer", "bogus"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--layer must be one of auto, module, commit/);
});
