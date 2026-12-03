import fs from "node:fs";
import path from "node:path";
import { out } from "./git.js";

/** Everything the tool needs to know about the repository it runs in. */
export function repoInfo(cwd = process.cwd()) {
  const gitDir = out(["rev-parse", "--absolute-git-dir"], { cwd });
  const top = out(["rev-parse", "--show-toplevel"], { cwd });
  const stateDir = path.join(gitDir, "merge-on-commit");
  const hooksDir = path.join(gitDir, "hooks");
  return { cwd, gitDir, top, stateDir, hooksDir };
}

export function ensureStateDir(repo) {
  fs.mkdirSync(repo.stateDir, { recursive: true });
  return repo.stateDir;
}

/** Read a JSON file, returning fallback when missing or unreadable. */
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

/** Repository-relative path (forward slashes) for a path given on the command line. */
export function relativeToRepo(repo, file) {
  return path.relative(repo.top, path.resolve(repo.cwd, file)).split(path.sep).join("/");
}
