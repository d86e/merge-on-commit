import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkDirty, checkDirtySafely, matchesJunk } from "../src/dirty.js";
import { git, makeRepo, moc, write } from "./helpers.mjs";

function baseRepo() {
  const dir = makeRepo();
  write(dir, ".gitignore", "node_modules/\n*.ignored.log\n");
  write(dir, "a.txt", "base\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  moc(dir, ["init"]);
  return dir;
}

function stage(dir, files) {
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  git(dir, ["add", "-A"]);
}

function commit(dir, message = "test commit", env = {}) {
  return spawnSync("git", ["commit", "-qm", message], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function head(dir) {
  return git(dir, ["rev-parse", "HEAD"]);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("staged conflict markers refuse the commit and print git's raw report", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, {
    "src/index.js": "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\n",
  });

  const result = commit(dir, "conflict markers");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /dirty check refused the commit/);
  assert.match(result.stderr, /leftover conflict marker/);
  assert.match(result.stderr, /src\/index\.js/);
  assert.match(result.stderr, /affected files: src\/index\.js/);
  assert.doesNotMatch(result.stderr, /\[merge-on-commit\] merged/, "the dirty gate runs before any merge");
  assert.equal(head(dir), before, "no commit may be created");
});

test("staged trailing whitespace is advisory and does not refuse the commit", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, { "clean.txt": "line with space \n" });

  const result = commit(dir, "trailing whitespace");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(head(dir), before);
  assert.doesNotMatch(result.stderr, /dirty check refused the commit/);
});

test("conflict markers inside .hive never block a commit", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, {
    ".hive/lessons/note.md": "---\nscope: *\n---\n<<<<<<< HEAD\nlesson text\n=======\nother\n>>>>>>> topic\n",
  });

  const result = commit(dir, "hive lesson with markers");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(head(dir), before);
});
test("conflict markers and junk inside tool state dirs never block", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, {
    ".claude/settings.json": "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> topic\n",
    ".codex/prompts/q.md": "<<<<<<< ours\n>>>>>>> theirs\n",
  });
  write(dir, ".dsh/debug.log", "junk log\n");

  const result = commit(dir, "tool state");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(head(dir), before);
});

test("MOC_CHECK_IGNORE extends the never-inspected paths", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, { "custom/notes.txt": "<<<<<<< HEAD\nours\n>>>>>>> theirs\n" });

  const blocked = commit(dir, "custom marker");
  assert.equal(blocked.status, 1, blocked.stderr);

  const allowed = commit(dir, "custom marker ignored", { MOC_CHECK_IGNORE: "custom/**" });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.notEqual(head(dir), before);
});
test("a clean staged commit passes the dirty gate", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, { "clean.txt": "clean line\n" });

  const result = commit(dir, "clean");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(head(dir), before);
  assert.doesNotMatch(result.stderr, /dirty check/);
});

test("untracked junk refuses the commit and lists every path", () => {
  const dir = baseRepo();
  const before = head(dir);
  stage(dir, { "clean.txt": "clean line\n" });
  write(dir, "debug.log", "log\n");
  write(dir, "temp.json", "{}\n");
  write(dir, "temp.xyz", "temp\n");
  write(dir, "patch.orig", "orig\n");
  write(dir, "patch.rej", "rej\n");
  write(dir, "notes.bak", "bak\n");
  write(dir, ".DS_Store", "ds\n");

  const result = commit(dir, "with junk");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /untracked junk in the working tree/);
  for (const file of ["debug.log", "temp.json", "temp.xyz", "patch.orig", "patch.rej", "notes.bak", ".DS_Store"]) {
    assert.match(result.stderr, new RegExp(escapeRegExp(file)));
  }
  assert.equal(head(dir), before);

  const listed = git(dir, ["ls-files", "--others", "--exclude-standard"]);
  for (const file of ["debug.log", "temp.json", "temp.xyz", "patch.orig", "patch.rej", "notes.bak", ".DS_Store"]) {
    assert.equal(listed.includes(file), true);
  }
});

test("ignored junk does not block the commit", () => {
  const dir = baseRepo();
  stage(dir, { "clean.txt": "clean line\n" });
  write(dir, "noise.ignored.log", "ignored\n");
  write(dir, "node_modules/pkg/tmp.tmp", "ignored tree\n");

  const result = commit(dir, "ignored junk");
  assert.equal(result.status, 0, result.stderr);
});

test("MOC_JUNK_ALLOW lists exceptions; other junk still blocks", () => {
  const dir = baseRepo();
  stage(dir, { "one.txt": "one\n" });
  write(dir, "keep.log", "allowed\n");

  let result = commit(dir, "allowed junk", { MOC_JUNK_ALLOW: "keep.log" });
  assert.equal(result.status, 0, result.stderr);

  stage(dir, { "two.txt": "two\n" });
  write(dir, "other.log", "not allowed\n");
  result = commit(dir, "blocked junk", { MOC_JUNK_ALLOW: "keep.log" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /other\.log/);
  assert.doesNotMatch(result.stderr, /keep\.log/);

  result = commit(dir, "wildcard allow", { MOC_JUNK_ALLOW: "*.log" });
  assert.equal(result.status, 0, result.stderr);
});

test("MOC_CHECK_DISABLE=1 turns the whole dirty gate off", () => {
  const dir = baseRepo();
  stage(dir, { "dirty.txt": "trailing space \n" });
  write(dir, "debug.log", "junk\n");

  const blocked = commit(dir, "blocked");
  assert.equal(blocked.status, 1, blocked.stderr);

  const allowed = commit(dir, "disabled", { MOC_CHECK_DISABLE: "1" });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(fs.readFileSync(path.join(dir, "dirty.txt"), "utf8"), /trailing space /);
});

test("junk matching covers the default patterns and leaves normal files alone", () => {
  const patterns = ["*.log", "*.tmp", "temp.*", "test.log", "temp.json", "*.orig", "*.rej", "*.bak", ".DS_Store"];
  for (const file of [
    "debug.log",
    "logs/app.log",
    "temp.json",
    "temp.whatever",
    "test.log",
    "x.orig",
    "x.rej",
    "x.bak",
    ".DS_Store",
    "nested/.DS_Store",
    "src/temp.ts",
  ]) {
    assert.equal(matchesJunk(file, patterns), true, file);
  }
  for (const file of ["main.js", "README.md", "test.json", "notes.log.md"]) {
    assert.equal(matchesJunk(file, patterns), false, file);
  }
});

test("an internal failure of the check is fail-open", () => {
  const dir = baseRepo();
  const throwing = () => {
    throw new Error("boom");
  };
  assert.throws(() => checkDirty({ top: dir }, { run: throwing }), /boom/);
  const safe = checkDirtySafely({ top: dir }, { run: throwing });
  assert.equal(safe.ok, true);
  assert.equal(safe.skipped, true);
  assert.match(safe.error, /boom/);
});