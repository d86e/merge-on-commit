import fs from "node:fs";
import path from "node:path";
import { applyTree, findResolutions, headConflictIds, mergeId, mergeStale } from "./merge.js";
import { checkDirtySafely, renderDirtyFailure } from "./dirty.js";
import { retryConflictedMerge } from "./renormalize.js";
import { ensureStateDir, readJson, repoInfo, writeJson } from "./repo.js";

const PENDING = "pending.json";

/**
 * git pre-commit: if the staged content was written from an older version,
 * merge it (three-way) and let the commit continue. Conflicts are committed
 * with markers instead of blocking — the committer resolves them afterwards.
 *
 * A dirty check runs before any merge work: staged whitespace errors and conflict
 * markers, or untracked junk in the working tree, refuse the commit. Internal errors
 * stay fail-open: only an explicit dirty result returns 1.
 */
export function preCommit() {
  if (process.env.MOC_DISABLE === "1") return 0;
  try {
    const repo = repoInfo(process.cwd());

    // Cheapest gate first: refuse staged whitespace/conflict markers and untracked
    // junk before the three-way merge does any work.
    const dirty = checkDirtySafely(repo, { env: process.env });
    if (dirty.skipped) {
      process.stderr.write("[merge-on-commit] dirty check skipped: " + dirty.error + " (the commit continues)\n");
    } else if (!dirty.ok) {
      process.stderr.write(renderDirtyFailure(dirty));
      return 1;
    }

    // A commit that resolves a conflict recorded by an earlier commit must never
    // be merged again: its HEAD still carries the markers, so a merge would nest
    // them. Detect it first and leave the content exactly as staged.
    const resolutions = findResolutions(repo);
    const exclude = new Set(resolutions.map((entry) => entry.path));
    let merge = mergeStale(repo, { exclude });
    // A conflicted three-way merge is retried once: conflicted files are
    // re-normalized (formatter when the repo has one, conservative whitespace
    // otherwise) and import-only conflict hunks are unioned. Anything that still
    // conflicts keeps the committed markers; failures are never fatal.
    let retry = null;
    if (merge && merge.conflicted && process.env.MOC_RENORMALIZE_DISABLE !== "1") {
      try {
        retry = retryConflictedMerge(repo, merge);
        if (retry.tree !== merge.merged) merge = { ...merge, merged: retry.tree, conflicted: retry.conflicted };
      } catch (error) {
        process.stderr.write("[merge-on-commit] re-normalize skipped: " + (error && error.message) + "\n");
      }
    }
    const didMerge = Boolean(merge) && merge.merged !== merge.staged;
    if (!didMerge && resolutions.length === 0) return 0;

    const pending = { at: Date.now(), resolve: resolutions.length > 0 ? headConflictIds(repo) : [] };

    if (didMerge) {
      applyTree(repo, merge.merged);
      pending.id = mergeId(merge);
      pending.conflicted = merge.conflicted;
      pending.paths = merge.stale.map((entry) => entry.path);
    }

    const stateDir = ensureStateDir(repo);
    writeJson(path.join(stateDir, PENDING), pending);

    if (didMerge) {
      const label = merge.conflicted ? "conflict committed" : "merged";
      process.stderr.write("[merge-on-commit] " + label + ": " + pending.paths.join(", ") + "\n");
    }
    if (retry && retry.replacements.length > 0) {
      const label = retry.conflicted ? "re-normalized (some markers remain)" : "re-normalized";
      process.stderr.write("[merge-on-commit] " + label + ": " + retry.replacements.join(", ") + "\n");
    }
    if (resolutions.length > 0) {
      process.stderr.write("[merge-on-commit] resolution recorded: " + resolutions.map((entry) => entry.path).join(", ") + "\n");
    }
    return 0;
  } catch (error) {
    process.stderr.write("[merge-on-commit] skipped: " + (error && error.message) + "\n");
    return 0;
  }
}

/** git prepare-commit-msg: record what the pre-commit hook did. */
export function prepareCommitMsg(messageFile, source) {
  if (process.env.MOC_DISABLE === "1") return 0;
  if (source === "merge" || source === "squash") return 0;
  try {
    const repo = repoInfo(process.cwd());
    const file = path.join(repo.stateDir, PENDING);
    const pending = readJson(file, null);
    if (!pending) return 0;

    const lines = [];
    if (pending.conflicted) {
      lines.push("Merge-Conflict: " + pending.id);
      lines.push("Conflicted-Paths: " + pending.paths.join(", "));
    } else if (pending.paths) {
      lines.push("Merged-Stale: " + pending.paths.join(", "));
    }
    for (const id of pending.resolve || []) lines.push("Resolve: " + id);
    if (lines.length === 0) {
      fs.rmSync(file, { force: true });
      return 0;
    }

    const existing = fs.readFileSync(messageFile, "utf8");
    const body = existing.replace(/\s*$/, "");
    fs.writeFileSync(messageFile, body + "\n\n" + lines.join("\n") + "\n");
    fs.rmSync(file, { force: true });
    return 0;
  } catch (error) {
    process.stderr.write("[merge-on-commit] trailer skipped: " + (error && error.message) + "\n");
    return 0;
  }
}