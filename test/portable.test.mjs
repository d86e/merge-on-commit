import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VERSION, git, makeRepo, moc, read, write } from "./helpers.mjs";

function hookText(dir, name = "pre-commit") {
  return read(dir, path.join(".git", "hooks", name));
}

function onPath(command) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** A PATH carrying only git/dirname plus the stubs a test asks for. */
function stubPath(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-stub-"));
  for (const name of ["git", "dirname"]) {
    const real = onPath(name);
    if (real) fs.symlinkSync(real, path.join(dir, name));
  }
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

function runHook(dir, name = "pre-commit", env = {}) {
  const result = spawnSync("/bin/sh", [path.join(dir, ".git", "hooks", name)], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function logger(log, label) {
  return "#!/bin/sh\necho \"" + label + " $*\" >> " + JSON.stringify(log) + "\nexit 0\n";
}

function fakeLocalMoc(dir, log, label = "local") {
  const file = path.join(dir, "node_modules", ".bin", "moc");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, logger(log, label));
  fs.chmodSync(file, 0o755);
  return file;
}

function installedRepo() {
  const dir = makeRepo({ installLocal: false });
  const result = moc(dir, ["init"]);
  assert.equal(result.status, 0, result.stderr);
  return dir;
}

test("init writes portable hooks: no machine path, no pinned node, npx fallback", () => {
  const dir = installedRepo();
  const markers = {
    "pre-commit": "pre-commit",
    "prepare-commit-msg": "prepare-commit-msg",
  };
  for (const [name, hook] of Object.entries(markers)) {
    const text = hookText(dir, name);
    assert.match(text, /# merge-on-commit/);
    assert.match(text, /node_modules\/\.bin\/moc/, name + " must prefer the repository install");
    assert.match(text, /npx --yes merge-on-commit@latest/, name + " must keep an npx fallback");
    assert.match(text, new RegExp("hook " + hook + ' "\\$@"'), name + " must pass arguments through");
    assert.doesNotMatch(text, /--no-install/, name + " must not use --no-install");
    assert.doesNotMatch(text, /\/Users\//, name + " must not embed a home directory");
    assert.doesNotMatch(text, /\.nvm/, name + " must not embed an nvm path");
    assert.ok(!text.includes(process.execPath), name + " must not pin the node binary");
    assert.ok(!text.includes(process.cwd()), name + " must not pin the checkout");
  }
  const raw = read(dir, path.join(".git", "merge-on-commit", "config.json"));
  assert.doesNotMatch(raw, /\/Users\//);
  assert.doesNotMatch(raw, /\.nvm/);
  assert.ok(!raw.includes(process.execPath), "config.json must not record the node binary");
  const config = JSON.parse(raw);
  assert.deepEqual(Object.keys(config), ["schemaVersion", "moc", "version", "installedAt"]);
  assert.equal(config.schemaVersion, 2);
  assert.equal(config.moc, "merge-on-commit");
  assert.equal(config.version, VERSION);
  assert.ok(!Number.isNaN(Date.parse(config.installedAt)), "installedAt must be a timestamp");
});

test("init migrates a legacy config to the portable schema", () => {
  const dir = installedRepo();
  const configPath = path.join(dir, ".git", "merge-on-commit", "config.json");
  fs.writeFileSync(configPath, JSON.stringify({
    version: 1,
    installedAt: "2026-01-02T03:04:05.000Z",
    hooksDir: path.join(dir, ".git", "hooks"),
    cli: "/opt/old-checkout/bin/moc.js",
    node: "/opt/old-node/bin/node",
  }, null, 2) + "\n");

  const before = moc(dir, ["doctor"]);
  assert.equal(before.status, 1, "doctor must flag the legacy config");
  assert.match(before.stdout, /legacy machine paths \(cli, node, hooksDir\)/);

  const result = moc(dir, ["init"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /migrated config: dropped machine paths \(cli, node, hooksDir\)/);

  const raw = fs.readFileSync(configPath, "utf8");
  assert.doesNotMatch(raw, /\/opt\//);
  assert.doesNotMatch(raw, /hooksDir|"cli"|"node"/);
  const config = JSON.parse(raw);
  assert.equal(config.schemaVersion, 2);
  assert.equal(config.moc, "merge-on-commit");
  assert.equal(config.version, VERSION);
  assert.equal(config.installedAt, "2026-01-02T03:04:05.000Z", "the install date survives migration");
  assert.equal(moc(dir, ["doctor"]).status, 0);
});

test("init --pin is the explicit opt-in for one machine-only path", () => {
  const dir = installedRepo();
  const configPath = path.join(dir, ".git", "merge-on-commit", "config.json");
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).pin, undefined, "init must not pin by default");

  const pinned = moc(dir, ["init", "--pin"]);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.match(pinned.stdout, /pinned hooks dir in config\.json/);
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(fs.realpathSync(config.pin), fs.realpathSync(path.join(dir, ".git", "hooks")));
  assert.equal(moc(dir, ["doctor"]).status, 0);

  // A later plain init keeps the existing pin instead of dropping it silently.
  moc(dir, ["init"]);
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).pin, config.pin);
});

test("the hook prefers the repository's node_modules/.bin/moc", () => {
  const dir = installedRepo();
  const log = path.join(dir, "calls.log");
  fakeLocalMoc(dir, log);
  const bin = stubPath({ npx: logger(log, "npx") });

  const result = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(dir, "calls.log").trim(), "local hook pre-commit");
  assert.doesNotMatch(result.stderr, /npx|not found/);
});

test("the hook falls back to a global moc on PATH before npx", () => {
  const dir = installedRepo();
  const log = path.join(dir, "calls.log");
  const bin = stubPath({ moc: logger(log, "global"), npx: logger(log, "npx") });

  const result = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(dir, "calls.log").trim(), "global hook pre-commit");
});

test("the hook's last resort is npx --yes merge-on-commit@latest", () => {
  const dir = installedRepo();
  const log = path.join(dir, "calls.log");
  const bin = stubPath({ npx: logger(log, "npx") });

  const result = runHook(dir, "prepare-commit-msg", { PATH: bin });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(dir, "calls.log").trim(), "npx --yes merge-on-commit@latest hook prepare-commit-msg");
});

test("a failed npx degrades to a friendly skip, and does not block the commit", () => {
  const dir = installedRepo();
  const bin = stubPath({ npx: '#!/bin/sh\necho "npm error network" >&2\nexit 1\n' });

  const result = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(result.status, 0, "a missing fallback must not block a commit");
  assert.match(result.stderr, /could not be resolved through npx; skipping its pre-commit check/);
  assert.doesNotMatch(result.stderr, /npm error/, "npm's own failure output stays silent");
});

test("a refusal from moc through npx still blocks the commit", () => {
  const dir = installedRepo();
  const bin = stubPath({ npx: '#!/bin/sh\necho "[merge-on-commit] skipped: boom" >&2\nexit 1\n' });

  const result = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[merge-on-commit\] skipped: boom/);
});

test("when nothing resolves the hook reports it once and exits 0", () => {
  const dir = installedRepo();
  const bin = stubPath();

  const result = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /merge-on-commit not found; skipping its pre-commit check/);
});

test("the replaced hook still runs first, by basename, and can veto the merge hook", () => {
  const dir = makeRepo({ installLocal: false });
  const log = path.join(dir, "calls.log");
  const hooks = path.join(dir, ".git", "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  for (const name of ["pre-commit", "prepare-commit-msg"]) {
    const file = path.join(hooks, name);
    fs.writeFileSync(file, "#!/bin/sh\necho \"previous\" >> " + JSON.stringify(log) + "\nexit 0\n");
    fs.chmodSync(file, 0o755);
  }
  const result = moc(dir, ["init"]);
  assert.equal(result.status, 0, result.stderr);

  for (const name of ["pre-commit", "prepare-commit-msg"]) {
    const text = hookText(dir, name);
    assert.ok(
      text.indexOf(name + ".moc-previous") < text.indexOf("npx --yes"),
      name + " must chain the hook it replaced before running itself",
    );
    assert.ok(
      text.includes('previous="$(dirname "$0")/' + name + '.moc-previous"'),
      name + " must chain the previous hook by basename, not an absolute path",
    );
  }

  fakeLocalMoc(dir, log);
  const bin = stubPath({ npx: logger(log, "npx") });
  assert.equal(runHook(dir, "pre-commit", { PATH: bin }).status, 0);
  assert.deepEqual(read(dir, "calls.log").trim().split("\n"), ["previous", "local hook pre-commit"]);

  // A failing previous hook stops the chain before moc runs (unchanged order).
  fs.writeFileSync(path.join(hooks, "pre-commit.moc-previous"), "#!/bin/sh\necho \"previous\" >> " + JSON.stringify(log) + "\nexit 3\n");
  fs.chmodSync(path.join(hooks, "pre-commit.moc-previous"), 0o755);
  fs.rmSync(log, { force: true });
  const vetoed = runHook(dir, "pre-commit", { PATH: bin });
  assert.equal(vetoed.status, 3);
  assert.deepEqual(read(dir, "calls.log").trim().split("\n"), ["previous"]);
});
