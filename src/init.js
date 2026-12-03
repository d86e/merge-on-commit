import fs from "node:fs";
import path from "node:path";
import { ensureStateDir, readJson, writeJson } from "./repo.js";

export const MARKER = "# merge-on-commit";
export const PACKAGE = "merge-on-commit";
export const COMMAND = "moc";
export const SCHEMA = 2;
export const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/** Absolute machine paths older releases recorded in the state file. */
const LEGACY_FIELDS = ["cli", "node", "hooksDir"];

/**
 * Build a pre-commit / prepare-commit-msg hook that finds the CLI when it runs.
 *
 * Nothing about this machine is baked in: the repository's own
 * node_modules/.bin/moc is preferred (the normal npm install), then a global
 * moc on PATH, then npx. The hook we replaced is chained first, by basename, and
 * the order is unchanged: previous hook, then merge-on-commit.
 */
function shim(hookName, previousName) {
  const lines = ["#!/bin/sh", MARKER];
  lines.push("# Portable: the CLI is resolved at run time, never pinned to one machine.");
  if (previousName) {
    lines.push('previous="$(dirname "$0")/' + previousName + '"');
    lines.push('if [ -x "$previous" ]; then');
    lines.push('  "$previous" "$@"');
    lines.push("  status=$?");
    lines.push('  if [ "$status" -ne 0 ]; then exit "$status"; fi');
    lines.push("fi");
  }
  lines.push('root=$(git rev-parse --show-toplevel 2>/dev/null) || root=');
  lines.push('if [ -n "$root" ] && [ -x "$root/node_modules/.bin/moc" ]; then');
  lines.push('  exec "$root/node_modules/.bin/moc" hook ' + hookName + ' "$@"');
  lines.push("fi");
  lines.push('if command -v moc >/dev/null 2>&1; then');
  lines.push("  exec moc hook " + hookName + ' "$@"');
  lines.push("fi");
  lines.push('if command -v npx >/dev/null 2>&1; then');
  lines.push("  # --yes keeps the fallback non-interactive; npm's own progress is silenced.");
  lines.push("  # A failed download degrades to a skip instead of blocking the commit.");
  lines.push('  output=$(npm_config_loglevel=silent npx --yes merge-on-commit@latest hook ' + hookName + ' "$@" 2>&1)');
  lines.push("  status=$?");
  lines.push('  if [ "$status" -eq 0 ]; then');
  lines.push('    [ -n "$output" ] && printf \'%s\\n\' "$output" >&2');
  lines.push("    exit 0");
  lines.push("  fi");
  lines.push('  case "$output" in');
  lines.push('    *"[merge-on-commit]"*)');
  lines.push('      printf \'%s\\n\' "$output" >&2');
  lines.push('      exit "$status"');
  lines.push("      ;;");
  lines.push("  esac");
  lines.push('  echo "merge-on-commit could not be resolved through npx; skipping its ' + hookName + ' check" >&2');
  lines.push("  exit 0");
  lines.push("fi");
  lines.push('echo "merge-on-commit not found; skipping its ' + hookName + ' check" >&2');
  lines.push("exit 0");
  return lines.join("\n") + "\n";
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

/** Legacy config fields present in an old install, if any. */
export function legacyFields(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  return LEGACY_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(config, field));
}

/**
 * Record only facts that survive a machine change: the tool's name, its version
 * and when it was installed. The hooks resolve the CLI themselves, so no node or
 * checkout path is needed. --pin is the single explicit escape hatch.
 */
function writeConfig(file, hooksDir, { pin = false } = {}) {
  const previous = readJson(file, null);
  const installedAt =
    previous && typeof previous.installedAt === "string" ? previous.installedAt : new Date().toISOString();
  const config = {
    schemaVersion: SCHEMA,
    moc: PACKAGE,
    version: VERSION,
    installedAt,
  };
  const pinned =
    pin ? hooksDir : previous && typeof previous.pin === "string" && path.isAbsolute(previous.pin) ? previous.pin : null;
  if (pinned) config.pin = pinned;
  writeJson(file, config);
  return { config, legacy: legacyFields(previous) };
}

/** Install the hooks into a repository. Idempotent. */
export function init(repo, { hooksPath, force = false, pin = false } = {}) {
  const hooksDir = hooksPath ? path.resolve(repo.cwd, hooksPath) : repo.hooksDir;
  ensureStateDir(repo);
  const results = [installOne(hooksDir, "pre-commit", force), installOne(hooksDir, "prepare-commit-msg", force)];
  const state = writeConfig(path.join(repo.stateDir, "config.json"), hooksDir, { pin });
  return { hooksDir, results, ...state };
}
