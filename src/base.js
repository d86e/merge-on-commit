import fs from "node:fs";
import path from "node:path";
import { git, hasHead, out } from "./git.js";
import { readJson, writeJson } from "./repo.js";

/**
 * Where the three-way merge base comes from.
 *
 * The base is the committed version the writer had in front of them. That is not
 * observable, so it is reconstructed from the file mtime: the version as of the
 * last commit at or before the file was last written.
 *
 * Two guards keep the guess on the safe side (an older base produces a visible
 * conflict; a newer base silently drops a change):
 *   1. if that commit is HEAD, HEAD was already in place before the write, so step
 *      back one commit;
 *   2. callers may pass an explicit base, which always wins.
 */
export function resolveBase(repo, file, { explicit } = {}) {
  if (explicit) return explicit;
  if (!hasHead(repo.top)) return null;

  const abs = path.join(repo.top, file);
  let mtime;
  try {
    mtime = Math.floor(fs.statSync(abs).mtimeMs / 1000);
  } catch {
    return null;
  }

  const commit = git(["rev-list", "-1", "--before=" + mtime, "HEAD", "--", file], {
    cwd: repo.top,
    allowFail: true,
  }).stdout.trim();
  if (!commit) return null;

  const headCommit = out(["rev-parse", "HEAD"], { cwd: repo.top });
  let baseCommit = commit;
  if (commit === headCommit) {
    const parent = git(["rev-parse", "--verify", "--quiet", "HEAD^1"], { cwd: repo.top, allowFail: true }).stdout.trim();
    if (!parent) return null;
    baseCommit = parent;
  }

  const blob = git(["rev-parse", baseCommit + ":" + file], { cwd: repo.top, allowFail: true }).stdout.trim();
  return blob || null;
}

/** Blob of file in HEAD, or null when the path does not exist there. */
export function headBlob(repo, file) {
  const blob = git(["rev-parse", "HEAD:" + file], { cwd: repo.top, allowFail: true }).stdout.trim();
  return blob || null;
}

/** File mode recorded in HEAD (100644 / 100755), defaulting to 100644. */
export function headMode(repo, file) {
  const line = git(["ls-tree", "HEAD", "--", file], { cwd: repo.top, allowFail: true }).stdout.trim();
  if (!line) return "100644";
  return line.split(/\s+/)[0] || "100644";
}

/** Text content of a blob, or an empty string. */
export function blobText(repo, blob) {
  const result = git(["cat-file", "blob", blob], { cwd: repo.top, allowFail: true });
  return result.status === 0 ? result.stdout : "";
}

/** True when the text carries git conflict markers. */
export function hasConflictMarkers(text) {
  return /^<<<<<<< /m.test(text) && /^=======$/m.test(text) && /^>>>>>>> /m.test(text);
}

/** True when a blob looks binary. */
export function isBinary(repo, blob) {
  const sample = git(["cat-file", "blob", blob], { cwd: repo.top, allowFail: true });
  if (sample.status !== 0) return false;
  return sample.stdout.slice(0, 8000).includes("\u0000");
}

const BASE_FILE = "bases.json";

/** Remember the blob each path had before a commit, for later base lookups. */
export function recordBases(repo, entries) {
  if (!entries || entries.length === 0) return;
  const file = path.join(repo.stateDir, BASE_FILE);
  const data = readJson(file, {});
  for (const entry of entries) data[entry.path] = { blob: entry.blob, at: Date.now() };
  writeJson(file, data);
}

export function knownBase(repo, file) {
  const entry = readJson(path.join(repo.stateDir, BASE_FILE), {})[file];
  return entry ? entry.blob : null;
}
