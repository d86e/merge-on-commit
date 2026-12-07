import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI = path.resolve(import.meta.dirname, "..", "bin", "moc.js");
export const PACKAGE = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "package.json"), "utf8"));
export const VERSION = PACKAGE.version;

export function git(cwd, args, options = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", ...options });
  if (result.status !== 0 && !options.allowFail) {
    throw new Error("git " + args.join(" ") + " failed: " + (result.stderr || result.stdout));
  }
  return result.stdout.trim();
}

export function moc(cwd, args, options = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", ...options });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "" };
}

/** Install node_modules/.bin/<name>, the layout npm creates next to this checkout. */
export function installLocalBin(dir, name = "moc", target = CLI) {
  const binDir = path.join(dir, "node_modules", ".bin");
  fs.mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, name);
  fs.writeFileSync(file, "#!/bin/sh\nexec node " + JSON.stringify(target) + ' "$@"\n');
  fs.chmodSync(file, 0o755);
  return file;
}

/**
 * Throwaway repository. By default it carries a local install of moc, because
 * that is what an npm user has; tests that exercise hook resolution itself pass
 * { installLocal: false }.
 */
export function makeRepo({ installLocal = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-test-"));
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  if (installLocal) installLocalBin(dir);
  return dir;
}

export function write(dir, file, content) {
  const abs = path.join(dir, file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

export function read(dir, file) {
  return fs.readFileSync(path.join(dir, file), "utf8");
}

export function show(dir, rev, file) {
  return git(dir, ["show", rev + ":" + file]);
}
