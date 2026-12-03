import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { git, out } from "./git.js";
import { blobText, hasConflictMarkers, headBlob, isBinary, resolveBase } from "./base.js";
import { ensureStateDir } from "./repo.js";

/** Split NUL-separated git output into entries. */
function splitNul(text) {
  return text.split("\u0000").filter((entry) => entry.length > 0);
}

/** Staged paths with their change status (A/M/D/R...). */
export function stagedChanges(repo) {
  const raw = git(["-c", "core.quotepath=false", "diff", "--cached", "--name-status", "-z"], {
    cwd: repo.top,
  }).stdout;
  const parts = splitNul(raw);
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    changes.push({ status: parts[i][0], path: parts[i + 1] });
  }
  return changes;
}

/**
 * Which staged paths carry content that was written from an older version.
 * Returns entries { path, base, head } — empty when nothing is stale.
 */
export function findStale(repo, { bases = {}, exclude = new Set() } = {}) {
  const stale = [];
  const skipped = [];
  for (const change of stagedChanges(repo)) {
    if (exclude.has(change.path)) {
      skipped.push({ path: change.path, reason: "resolving-conflict" });
      continue;
    }
    if (change.status !== "M" && change.status !== "T") {
      skipped.push({ path: change.path, reason: "not-a-modification" });
      continue;
    }
    const head = headBlob(repo, change.path);
    if (!head) {
      skipped.push({ path: change.path, reason: "new-file" });
      continue;
    }
    const base = resolveBase(repo, change.path, { explicit: bases[change.path] });
    if (!base) {
      skipped.push({ path: change.path, reason: "no-base" });
      continue;
    }
    if (base === head) {
      skipped.push({ path: change.path, reason: "up-to-date" });
      continue;
    }
    if (isBinary(repo, head) || isBinary(repo, base)) {
      skipped.push({ path: change.path, reason: "binary" });
      continue;
    }
    stale.push({ path: change.path, base, head });
  }
  return { stale, skipped };
}

/**
 * Staged paths whose HEAD version still carries conflict markers: the committer
 * is resolving a conflict that a previous commit recorded. These must never be
 * merged again, or the markers would nest.
 */
export function findResolutions(repo) {
  const resolutions = [];
  for (const change of stagedChanges(repo)) {
    if (change.status !== "M" && change.status !== "T") continue;
    const head = headBlob(repo, change.path);
    if (!head) continue;
    if (!hasConflictMarkers(blobText(repo, head))) continue;
    resolutions.push({ path: change.path });
  }
  return resolutions;
}

/** Conflict ids recorded in the message of HEAD. */
export function headConflictIds(repo) {
  const body = git(["log", "-1", "--format=%B"], { cwd: repo.top, allowFail: true }).stdout;
  const ids = [];
  const pattern = /^Merge-Conflict:\s*(\S+)\s*$/gm;
  let match;
  while ((match = pattern.exec(body)) !== null) ids.push(match[1]);
  return ids;
}

/** Tree of the current index. */
export function stagedTree(repo) {
  return out(["write-tree"], { cwd: repo.top });
}

/**
 * Build a tree that is HEAD with every stale path replaced by its base blob.
 * Unchanged paths stay identical to HEAD, so they merge as no-ops.
 */
export function buildBaseTree(repo, stale) {
  const stateDir = ensureStateDir(repo);
  const indexFile = path.join(stateDir, "index-base-" + process.pid + "-" + crypto.randomBytes(4).toString("hex"));
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    git(["read-tree", "HEAD"], { cwd: repo.top, env });
    const args = ["update-index", "--add"];
    for (const entry of stale) {
      const mode = out(["ls-tree", "HEAD", "--", entry.path], { cwd: repo.top }).split(/\s+/)[0] || "100644";
      args.push("--cacheinfo", mode + "," + entry.base + "," + entry.path);
    }
    git(args, { cwd: repo.top, env });
    return out(["write-tree"], { cwd: repo.top, env });
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

/**
 * Merge the staged tree with HEAD using the reconstructed base tree.
 * Returns { merged, conflicted, stale } or null when nothing is stale.
 */
export function mergeStale(repo, options = {}) {
  const { stale } = findStale(repo, options);
  if (stale.length === 0) return null;

  const baseTree = buildBaseTree(repo, stale);
  const ours = out(["rev-parse", "HEAD^{tree}"], { cwd: repo.top });
  const theirs = stagedTree(repo);

  const result = git(["merge-tree", "--write-tree", "--merge-base=" + baseTree, ours, theirs], {
    cwd: repo.top,
    allowFail: true,
  });
  const firstLine = (result.stdout || "").split("\n")[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(firstLine)) {
    throw new Error("merge-tree produced no tree: " + (result.stderr || result.stdout).trim());
  }

  return {
    merged: firstLine,
    staged: theirs,
    baseTree,
    conflicted: result.status !== 0,
    stale,
  };
}

/** Replace the index with a tree (index only; the working tree is untouched). */
export function applyTree(repo, tree) {
  git(["read-tree", tree], { cwd: repo.top });
}

/** Stable id for one merge attempt, used in commit trailers. */
export function mergeId(merge) {
  const hash = crypto.createHash("sha256");
  hash.update(merge.baseTree);
  hash.update(merge.staged);
  for (const entry of merge.stale) hash.update(entry.path);
  return hash.digest("hex").slice(0, 12);
}
