import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { git, makeRepo, moc, read, write } from "./helpers.mjs";

function commitFiles(dir, files, message) {
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message]);
}

function baseRepo() {
  const dir = makeRepo();
  commitFiles(dir, { "base.txt": "base\n" }, "base");
  return dir;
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

function worktreeCount(dir) {
  return git(dir, ["worktree", "list", "--porcelain"]).split("\n").filter((line) => line.startsWith("worktree ")).length;
}

/** Run moc with its temp directory scoped, so cleanup can be asserted without racing other tests. */
function scopedTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "moc-train-scope-"));
}

test("the train merges passing commits, ejects a failing test and continues", () => {
  const dir = baseRepo();
  git(dir, ["checkout", "-qb", "topic"]);
  commitFiles(dir, { "a.txt": "one\n" }, "c1");
  commitFiles(dir, { "b.txt": "bad\n" }, "c2");
  commitFiles(dir, { "c.txt": "three\n" }, "c3");
  git(dir, ["checkout", "-q", "main"]);
  const oldMain = git(dir, ["rev-parse", "main"]);
  const scope = scopedTemp();

  const result = moc(
    dir,
    ["train", "--onto", "main", "--range", "main..topic", "--test", "if [ -f b.txt ]; then exit 1; fi"],
    { env: { ...process.env, TMPDIR: scope } },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} c1/);
  assert.match(result.stdout, /ejected\s+[0-9a-f]{8} c2: tests failed/);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} c3/);
  assert.match(result.stdout, /merged 2, ejected 1, skipped 0/);
  assert.match(result.stdout, /fast-forward: main -> [0-9a-f]{8}/);

  const log = git(dir, ["log", "--oneline", "main"]);
  assert.match(log, / c1$/m);
  assert.match(log, / c3$/m);
  assert.doesNotMatch(log, / c2$/m);
  assert.equal(fs.existsSync(path.join(dir, "a.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "c.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "b.txt")), false, "the ejected commit must not land");
  assert.equal(git(dir, ["status", "--porcelain"]), "");
  assert.equal(worktreeCount(dir), 1, "the temporary worktree must be removed");
  assert.deepEqual(fs.readdirSync(scope), [], "temporary worktrees must be cleaned up");
  fs.rmSync(scope, { recursive: true, force: true });
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", oldMain, "main"], { cwd: dir }).status, 0);
});

test("a conflicting commit is ejected and leaves no cherry-pick state behind", () => {
  const dir = baseRepo();
  commitFiles(dir, { "shared.txt": "L1\nL2\nL3\n" }, "shared base");
  git(dir, ["checkout", "-qb", "topic"]);
  commitFiles(dir, { "shared.txt": "L1\nTOPIC\nL3\n" }, "conflict-commit");
  commitFiles(dir, { "topic.txt": "topic other\n" }, "clean-commit");
  git(dir, ["checkout", "-q", "main"]);
  commitFiles(dir, { "shared.txt": "L1\nMAIN\nL3\n" }, "main edit");
  const scope = scopedTemp();

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true"], {
    env: { ...process.env, TMPDIR: scope },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /ejected\s+[0-9a-f]{8} conflict-commit: conflict: shared\.txt/);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} clean-commit/);
  assert.equal(read(dir, "shared.txt"), "L1\nMAIN\nL3\n");
  assert.equal(fs.existsSync(path.join(dir, "topic.txt")), true);
  assert.equal(git(dir, ["status", "--porcelain"]), "");
  assert.equal(fs.existsSync(path.join(dir, ".git", "CHERRY_PICK_HEAD")), false);
  assert.equal(fs.existsSync(path.join(dir, ".git", "MERGE_HEAD")), false);
  assert.equal(worktreeCount(dir), 1);
  assert.deepEqual(fs.readdirSync(scope), [], "temporary worktrees must be cleaned up");
  fs.rmSync(scope, { recursive: true, force: true });
});

test("when every commit is ejected the target branch does not move", () => {
  const dir = baseRepo();
  commitFiles(dir, { "shared.txt": "L1\nL2\nL3\n" }, "shared base");
  git(dir, ["checkout", "-qb", "topic"]);
  commitFiles(dir, { "shared.txt": "L1\nTOPIC\nL3\n" }, "only-commit");
  git(dir, ["checkout", "-q", "main"]);
  commitFiles(dir, { "shared.txt": "L1\nMAIN\nL3\n" }, "main edit");
  const before = git(dir, ["rev-parse", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic", "--test", "true"]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /merged 0, ejected 1, skipped 0/);
  assert.match(result.stdout, /fast-forward: nothing to merge/);
  assert.equal(git(dir, ["rev-parse", "main"]), before);
  assert.equal(worktreeCount(dir), 1);
});

test("without pnpm the tests are skipped and the skip is clearly reported", () => {
  const dir = baseRepo();
  git(dir, ["checkout", "-qb", "topic"]);
  commitFiles(dir, { "landed.txt": "landed\n" }, "no-pnpm-commit");
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..topic"], {
    env: { PATH: pathWithoutPnpm() },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /merged\s+[0-9a-f]{8} no-pnpm-commit/);
  assert.match(result.stdout, /tests: skipped: pnpm not found/);
  assert.match(result.stdout, /merged 1, ejected 0, skipped 0/);
  assert.equal(fs.existsSync(path.join(dir, "landed.txt")), true);
});

test("merge commits are skipped with a reason, not ejected", () => {
  const dir = baseRepo();
  git(dir, ["checkout", "-qb", "side1"]);
  commitFiles(dir, { "one.txt": "one\n" }, "f1");
  git(dir, ["checkout", "-qb", "side2", "main"]);
  commitFiles(dir, { "two.txt": "two\n" }, "f2");
  git(dir, ["checkout", "-q", "side1"]);
  git(dir, ["merge", "--no-ff", "-m", "merge side2", "side2"]);
  git(dir, ["checkout", "-q", "main"]);

  const result = moc(dir, ["train", "--onto", "main", "--range", "main..side1", "--test", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /skipped\s+[0-9a-f]{8} merge side2: merge commit/);
  assert.match(result.stdout, /ejected 0/);
  assert.match(result.stdout, /skipped 1/);
  assert.equal(fs.existsSync(path.join(dir, "one.txt")), true);
  assert.equal(fs.existsSync(path.join(dir, "two.txt")), true);
});

test("the merge-train alias runs and missing flags are usage errors", () => {
  const dir = baseRepo();
  git(dir, ["checkout", "-qb", "topic"]);
  commitFiles(dir, { "alias.txt": "alias\n" }, "alias-commit");
  git(dir, ["checkout", "-q", "main"]);

  assert.equal(moc(dir, ["train", "--onto", "main"]).status, 2);
  assert.equal(moc(dir, ["train", "--range", "main..topic"]).status, 2);

  const empty = moc(dir, ["train", "--onto", "main", "--range", "main..main"]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /contains no commits/);

  const badRange = moc(dir, ["train", "--onto", "main", "--range", "nope"]);
  assert.equal(badRange.status, 1);
  assert.match(badRange.stderr, /--range must look like/);

  const sha = git(dir, ["rev-parse", "main"]);
  const badOnto = moc(dir, ["train", "--onto", sha, "--range", "main..topic"]);
  assert.equal(badOnto.status, 1);
  assert.match(badOnto.stderr, /--onto must name a local branch/);

  const alias = moc(dir, ["merge-train", "--onto", "main", "--range", "main..topic", "--test", "true"]);
  assert.equal(alias.status, 0, alias.stderr);
  assert.match(alias.stdout, /merged 1, ejected 0, skipped 0/);
});