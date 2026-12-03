import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI = path.resolve(import.meta.dirname, "..", "bin", "moc.js");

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

export function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-test-"));
  git(dir, ["init", "-q", "."]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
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
