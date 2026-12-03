import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStateDir, writeJson } from "./repo.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "bin", "moc.js");
const MARKER = "# merge-on-commit";

function shim(hookName, previous) {
  const lines = ["#!/bin/sh", MARKER];
  if (previous) {
    lines.push('if [ -x "$(dirname "$0")/__PREV__" ]; then');
    lines.push('  "$(dirname "$0")/__PREV__" "$@" || exit $?');
    lines.push("fi");
  }
  lines.push("exec " + JSON.stringify(process.execPath) + " " + JSON.stringify(CLI) + " hook " + hookName + ' "$@"');
  return lines.map((line) => line.split("__PREV__").join(previous || "")).join("\n") + "\n";
}

function installOne(hooksDir, hookName, force) {
  fs.mkdirSync(hooksDir, { recursive: true });
  const target = path.join(hooksDir, hookName);
  const backup = path.join(hooksDir, hookName + ".moc-previous");
  let previous = null;

  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target, "utf8");
    if (existing.includes(MARKER)) {
      if (fs.existsSync(backup)) previous = path.basename(backup);
    } else if (force) {
      fs.rmSync(target, { force: true });
    } else {
      fs.rmSync(backup, { force: true });
      fs.renameSync(target, backup);
      fs.chmodSync(backup, 0o755);
      previous = path.basename(backup);
    }
  }

  fs.writeFileSync(target, shim(hookName, previous));
  fs.chmodSync(target, 0o755);
  return { hook: hookName, installed: target, previous };
}

/** Install the hooks into a repository. Idempotent. */
export function init(repo, { hooksPath, force = false } = {}) {
  const hooksDir = hooksPath ? path.resolve(repo.cwd, hooksPath) : repo.hooksDir;
  ensureStateDir(repo);
  const results = [installOne(hooksDir, "pre-commit", force), installOne(hooksDir, "prepare-commit-msg", force)];
  writeJson(path.join(repo.stateDir, "config.json"), {
    version: 1,
    installedAt: new Date().toISOString(),
    hooksDir,
    cli: CLI,
    node: process.execPath,
  });
  return { hooksDir, results };
}
