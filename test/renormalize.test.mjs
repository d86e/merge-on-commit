import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { detectFormatter, normalizeWhitespace } from "../src/format.js";
import { isImportLike, unionImportHunk, unionImports } from "../src/imports.js";
import { git, makeRepo, moc, show, write } from "./helpers.mjs";

function commitGit(dir, message, env = {}) {
  return spawnSync("git", ["commit", "-qm", message], {
    cwd: dir,
    encoding: "utf8",
    // These fixtures stage intentionally dirty whitespace to exercise re-normalization;
    // the pre-commit dirty gate is covered by test/dirty.test.mjs, so disable it here.
    env: { ...process.env, MOC_RENORMALIZE_DISABLE: "", MOC_CHECK_DISABLE: "1", ...env },
  });
}

function setupRepo(files) {
  const dir = makeRepo();
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  const init = moc(dir, ["init"]);
  assert.equal(init.status, 0, init.stderr);
  return dir;
}

function agentCommit(dir, files, message = "agent") {
  const args = ["commit", "-m", message];
  for (const [file, content] of Object.entries(files)) {
    const source = file.replace(/[\\/]/g, "-") + ".agent";
    write(dir, source, content);
    args.push("--set", file + "=" + source);
  }
  const result = moc(dir, args);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function writePrettierStub(dir, body) {
  write(dir, ".prettierrc", "{}" + "\n");
  const bin = path.join(dir, "node_modules", ".bin", "prettier");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "#!/bin/sh\n" + body);
  fs.chmodSync(bin, 0o755);
  return bin;
}

const WHITESPACE_CALLS = 'echo "$@" >> "$PWD/prettier-calls.log"\nsed -e "s/^[[:space:]]*//" -e "s/[[:space:]]*$//"\n';

test("normalizeWhitespace only removes unsafe whitespace and keeps the line ending", () => {
  const crlf = normalizeWhitespace("one  \r\ntwo\t\r\n\r\n");
  assert.equal(crlf.eol, "\r\n");
  assert.equal(crlf.text, "one\ntwo\n");
  const lf = normalizeWhitespace("a\n\n\nb   \n\n");
  assert.equal(lf.eol, "\n");
  assert.equal(lf.text, "a\n\n\nb\n");
  assert.deepEqual(normalizeWhitespace(""), { text: "", eol: "\n" });
});

test("detectFormatter prefers an installed, configured formatter and never invents one", () => {
  const dir = makeRepo();
  assert.equal(detectFormatter({ top: dir }), null, "no config means no formatter");

  write(dir, ".prettierrc", "{}" + "\n");
  assert.equal(detectFormatter({ top: dir }), null, "config without an installed binary is not usable");

  const prettier = writePrettierStub(dir, "exit 0\n");
  assert.equal(detectFormatter({ top: dir }).kind, "prettier");
  assert.ok(detectFormatter({ top: dir }).command.startsWith(prettier) || detectFormatter({ top: dir }).command === prettier);

  fs.rmSync(path.join(dir, ".prettierrc"), { force: true });
  write(dir, ".eslintrc.json", "{}" + "\n");
  assert.equal(detectFormatter({ top: dir }), null, "eslint config without an installed binary is not usable");
  const eslint = path.join(dir, "node_modules", ".bin", "eslint");
  fs.writeFileSync(eslint, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(eslint, 0o755);
  assert.equal(detectFormatter({ top: dir }).kind, "eslint");
});

test("import union handles imports, requires and comments but never code", () => {
  assert.ok(isImportLike('import a from "a";'));
  assert.ok(isImportLike('import "./side-effect";'));
  assert.ok(isImportLike('import type { T } from "t";'));
  assert.ok(isImportLike('const fs = require("fs");'));
  assert.ok(isImportLike('const { a, b } = require("c");'));
  assert.ok(isImportLike('export { x } from "x";'));
  assert.ok(!isImportLike("const value = 1;"));

  const merged = unionImportHunk(
    ['import b from "b";', '// keep me'],
    ['import c from "c";', 'import b from "b";'],
  );
  assert.deepEqual(merged, ['import b from "b";', "// keep me", 'import c from "c";']);

  assert.equal(unionImportHunk(['import b from "b";'], ["const x = 1;"]), null, "a code side is left untouched");
  assert.equal(unionImportHunk(["import b from \"b\";"], []), null, "a removal is not an import-only union");
});

test("unionImports only replaces import-only hunks", () => {
  const text = [
    '<<<<<<< ours',
    'import b from "b";',
    '=======',
    'import c from "c";',
    '>>>>>>> theirs',
    "const value = keep();",
    '<<<<<<< ours',
    "const timeout = 1;",
    "=======",
    "const timeout = 2;",
    ">>>>>>> theirs",
    "",
  ].join("\n");
  const result = unionImports(text);
  assert.equal(result.changed, true);
  assert.equal(result.resolvedHunks, 1);
  assert.equal(result.unresolvedHunks, 1);
  assert.doesNotMatch(result.text.split("const value")[0], /<<<<<<</);
  assert.match(result.text, /import b from "b";/);
  assert.match(result.text, /import c from "c";/);
  assert.match(result.text, /<<<<<<< ours/);
  assert.match(result.text, /const timeout = 2;/);
});

test("whitespace-only conflicts are re-normalized into a clean merge", () => {
  const dir = setupRepo({ "index.js": "L1\nL2\nL3\n" });
  agentCommit(dir, { "index.js": "L1\nA   \nL3\n" });
  write(dir, "index.js", "L1\nA\t\nL3\n");
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash");
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(show(dir, "HEAD", "index.js"), "L1\nA\nL3");
  assert.match(commit.stderr, /\[merge-on-commit\] re-normalized: index\.js/);
  const body = git(dir, ["log", "-1", "--format=%B"]);
  assert.match(body, /Merged-Stale: index\.js/);
  assert.doesNotMatch(body, /Merge-Conflict/);
});

test("the retry can be disabled and then the conflict markers are committed", () => {
  const dir = setupRepo({ "index.js": "L1\nL2\nL3\n" });
  agentCommit(dir, { "index.js": "L1\nA   \nL3\n" });
  write(dir, "index.js", "L1\nA\nL3\n");
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash", { MOC_RENORMALIZE_DISABLE: "1" });
  assert.equal(commit.status, 0, commit.stderr);
  assert.match(show(dir, "HEAD", "index.js"), /<<<<<<</);
  assert.match(git(dir, ["log", "-1", "--format=%B"]), /Merge-Conflict/);
});

test("a configured formatter is used to re-normalize only the conflicted path", () => {
  const dir = setupRepo({
    "a.txt": "A1\nA2\nA3\n",
    "b.txt": "B1\nB2\nB3\n",
  });
  writePrettierStub(dir, WHITESPACE_CALLS);
  agentCommit(dir, { "a.txt": "A1\nA2\nA3-agent\n", "b.txt": "B1\nB   \nB3\n" });

  write(dir, "a.txt", "A1-bash\nA2\nA3\n");
  write(dir, "b.txt", "B1\nB\nB3\n");
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash");
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(show(dir, "HEAD", "a.txt"), "A1-bash\nA2\nA3-agent");
  assert.equal(show(dir, "HEAD", "b.txt"), "B1\nB\nB3");
  assert.match(commit.stderr, /re-normalized: b\.txt/);

  const calls = fs.readFileSync(path.join(dir, "prettier-calls.log"), "utf8").trim().split("\n");
  assert.equal(calls.length, 3, calls.join("\n"));
  for (const call of calls) {
    assert.match(call, /--stdin-filepath b\.txt$/);
  }
});

test("import-only conflict hunks are unioned and comments survive", () => {
  const dir = setupRepo({
    "index.js": 'import a from "a";\n\nconst value = 1;\n',
  });
  agentCommit(dir, {
    "index.js": 'import a from "a";\n// b is needed\nimport b from "b";\n\nconst value = 1;\n',
  });
  write(dir, "index.js", 'import a from "a";\nimport c from "c";\n\nconst value = 1;\n');
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash");
  assert.equal(commit.status, 0, commit.stderr);
  const blob = show(dir, "HEAD", "index.js");
  assert.doesNotMatch(blob, /<<<<<<</);
  assert.match(blob, /import a from "a";/);
  assert.match(blob, /\/\/ b is needed/);
  assert.match(blob, /import b from "b";/);
  assert.match(blob, /import c from "c";/);
  assert.match(git(dir, ["log", "-1", "--format=%B"]), /Merged-Stale/);
});

test("non-import conflicts stay for a human: imports are unioned, the code conflict remains", () => {
  const dir = setupRepo({
    "index.js": 'import a from "a";\nconst value = 1;\n',
  });
  agentCommit(dir, {
    "index.js": 'import a from "a";\nimport b from "b";\nconst value = 10;\n',
  });
  write(dir, "index.js", 'import a from "a";\nimport c from "c";\nconst value = 20;\n');
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash");
  assert.equal(commit.status, 0, commit.stderr);
  const blob = show(dir, "HEAD", "index.js");
  assert.match(blob, /import b from "b";/);
  assert.match(blob, /import c from "c";/);
  assert.equal((blob.match(/^<<<<<<< /gm) || []).length, 1, blob);
  assert.match(blob, /const value = 10;/);
  assert.match(blob, /const value = 20;/);
  assert.match(git(dir, ["log", "-1", "--format=%B"]), /Merge-Conflict/);
});

test("a formatter that exits non-zero falls back to whitespace re-normalization", () => {
  const dir = setupRepo({ "index.js": "L1\nL2\nL3\n" });
  writePrettierStub(dir, "exit 1\n");
  agentCommit(dir, { "index.js": "L1\nA   \nL3\n" });
  write(dir, "index.js", "L1\nA\nL3\n");
  git(dir, ["add", "-A"]);

  const commit = commitGit(dir, "bash");
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(show(dir, "HEAD", "index.js"), "L1\nA\nL3");
  assert.doesNotMatch(show(dir, "HEAD", "index.js"), /<<<<<<</);
});

test("a hanging formatter fails open: the commit lands with markers, quickly", () => {
  const dir = setupRepo({ "index.js": "L1\nL2\nL3\n" });
  writePrettierStub(dir, "sleep 10\n");
  agentCommit(dir, { "index.js": "L1\nOURS\nL3\n" });
  write(dir, "index.js", "L1\nTHEIRS\nL3\n");
  git(dir, ["add", "-A"]);

  const started = Date.now();
  const commit = commitGit(dir, "bash", {
    MOC_RENORMALIZE_FILE_TIMEOUT_MS: "200",
    MOC_RENORMALIZE_TOTAL_TIMEOUT_MS: "800",
  });
  const elapsed = Date.now() - started;
  assert.equal(commit.status, 0, commit.stderr);
  assert.ok(elapsed < 8000, "the formatter timeout must bound the hook, took " + elapsed + "ms");
  assert.match(show(dir, "HEAD", "index.js"), /<<<<<<</);
  assert.match(git(dir, ["log", "-1", "--format=%B"]), /Merge-Conflict/);
});
