import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { git, makeRepo, moc, read, show, write } from "./helpers.mjs";

const BASE = "L1\nL2\nL3\n";

function setup() {
  const dir = makeRepo();
  write(dir, "index.js", BASE);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  const init = moc(dir, ["init"]);
  assert.equal(init.status, 0, init.stderr);
  return dir;
}

test("init installs both hooks and stays idempotent", () => {
  const dir = setup();
  const hooks = path.join(dir, ".git", "hooks");
  for (const hook of ["pre-commit", "prepare-commit-msg"]) {
    assert.ok(fs.existsSync(path.join(hooks, hook)), hook + " missing");
    assert.match(fs.readFileSync(path.join(hooks, hook), "utf8"), /# merge-on-commit/);
  }
  assert.equal(moc(dir, ["init"]).status, 0);
  assert.ok(!fs.existsSync(path.join(hooks, "pre-commit.moc-previous-2")));
});

test("merges a stale commit made with plain git", () => {
  const dir = setup();
  write(dir, "/tmp-agent.js", "");
  write(dir, "agent.js", "L1\nL2\nL3-agent\n");
  const agent = moc(dir, ["commit", "-m", "agent: L3", "--set", "index.js=agent.js"]);
  assert.equal(agent.status, 0, agent.stderr);

  write(dir, "index.js", "L1-bash\nL2\nL3\n");
  git(dir, ["add", "index.js"]);
  git(dir, ["commit", "-qm", "bash: L1"]);

  assert.equal(show(dir, "HEAD", "index.js"), "L1-bash\nL2\nL3-agent");
  assert.equal(read(dir, "index.js"), "L1-bash\nL2\nL3\n", "working tree must stay untouched");
});

test("commits conflicts with markers instead of blocking", () => {
  const dir = setup();
  write(dir, "agent.js", "L1\nOURS\nL3\n");
  moc(dir, ["commit", "-m", "agent: L2", "--set", "index.js=agent.js"]);
  write(dir, "index.js", "L1\nTHEIRS\nL3\n");
  git(dir, ["add", "index.js"]);
  git(dir, ["commit", "-qm", "bash: L2"]);

  const blob = show(dir, "HEAD", "index.js");
  assert.match(blob, /<<<<<<</);
  assert.match(blob, /=======/);
  assert.match(blob, />>>>>>>/);

  const body = git(dir, ["log", "-1", "--format=%B"]);
  assert.match(body, /Merge-Conflict: [0-9a-f]{12}/);
  assert.match(body, /Conflicted-Paths: index.js/);

  const status = moc(dir, ["status", "--json"]);
  const list = JSON.parse(status.stdout);
  assert.equal(list.length, 1);
  assert.equal(list[0].resolved, false);
});

test("moc commit leaves other staged paths alone", () => {
  const dir = setup();
  write(dir, "other.txt", "one\n");
  git(dir, ["add", "other.txt"]);
  git(dir, ["commit", "-qm", "other"]);

  write(dir, "other.txt", "two\n");
  git(dir, ["add", "other.txt"]);
  write(dir, "index.js", "L1\nL2\nL3-agent\n");

  const result = moc(dir, ["commit", "-m", "agent: L3", "index.js"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(show(dir, "HEAD", "index.js"), "L1\nL2\nL3-agent");
  assert.match(git(dir, ["status", "--porcelain"]), /^M  other\.txt$/m);
});

test("does nothing when the content is current", () => {
  const dir = setup();
  write(dir, "index.js", "L1\nL2\nL3-later\n");
  git(dir, ["add", "index.js"]);
  git(dir, ["commit", "-qm", "normal"]);
  const body = git(dir, ["log", "-1", "--format=%B"]);
  assert.doesNotMatch(body, /Merged-Stale|Merge-Conflict/);
  assert.equal(show(dir, "HEAD", "index.js"), "L1\nL2\nL3-later");
});

test("dry run does not move the branch", () => {
  const dir = setup();
  const before = git(dir, ["rev-parse", "HEAD"]);
  write(dir, "index.js", "L1\nL2\nL3-x\n");
  const result = moc(dir, ["commit", "-m", "dry", "--dry-run", "index.js"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(dir, ["rev-parse", "HEAD"]), before);
});

test("new files staged by the other writer survive the merge", () => {
  const dir = setup();
  write(dir, "agent.js", "L1\nL2\nL3-agent\n");
  moc(dir, ["commit", "-m", "agent: L3", "--set", "index.js=agent.js"]);

  write(dir, "index.js", "L1-bash\nL2\nL3\n");
  write(dir, "added.txt", "new file\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "bash: L1 + new file"]);

  assert.equal(show(dir, "HEAD", "index.js"), "L1-bash\nL2\nL3-agent");
  assert.equal(show(dir, "HEAD", "added.txt"), "new file");
});

test("resolving a committed conflict does not nest markers", () => {
  const dir = setup();
  write(dir, "agent.js", "L1\nOURS\nL3\n");
  moc(dir, ["commit", "-m", "agent: L2", "--set", "index.js=agent.js"]);
  write(dir, "index.js", "L1\nTHEIRS\nL3\n");
  git(dir, ["add", "index.js"]);
  git(dir, ["commit", "-qm", "bash: L2"]);

  const conflictBody = git(dir, ["log", "-1", "--format=%B"]);
  const id = (conflictBody.match(/Merge-Conflict:\s*(\S+)/) || [])[1];
  assert.ok(id, "conflict id missing");

  write(dir, "index.js", "L1\nMERGED\nL3\n");
  git(dir, ["add", "index.js"]);
  git(dir, ["commit", "-qm", "resolve the conflict"]);

  const blob = show(dir, "HEAD", "index.js");
  assert.equal(blob, "L1\nMERGED\nL3", "resolution must be committed verbatim");
  assert.doesNotMatch(blob, /<<<<<<</);

  const body = git(dir, ["log", "-1", "--format=%B"]);
  assert.match(body, new RegExp("Resolve: " + id));

  const status = JSON.parse(moc(dir, ["status", "--json"]).stdout);
  const entry = status.find((item) => item.id === id);
  assert.ok(entry, "conflict missing from status");
  assert.equal(entry.resolved, true);
});
