import fs from "node:fs";
import path from "node:path";
import { applyTree, mergeId, mergeStale } from "./merge.js";
import { ensureStateDir, readJson, repoInfo, writeJson } from "./repo.js";

const PENDING = "pending.json";

/**
 * git pre-commit: if the staged content was written from an older version,
 * merge it (three-way) and let the commit continue. Conflicts are committed
 * with markers instead of blocking — the committer resolves them afterwards.
 *
 * Fails open: an internal error here never blocks a commit.
 */
export function preCommit() {
  if (process.env.MOC_DISABLE === "1") return 0;
  try {
    const repo = repoInfo(process.cwd());
    const merge = mergeStale(repo);
    if (!merge) return 0;
    if (merge.merged === merge.staged) return 0;

    applyTree(repo, merge.merged);

    const id = mergeId(merge);
    const paths = merge.stale.map((entry) => entry.path);
    const stateDir = ensureStateDir(repo);
    writeJson(path.join(stateDir, PENDING), { id, conflicted: merge.conflicted, paths, at: Date.now() });

    const label = merge.conflicted ? "conflict committed" : "merged";
    process.stderr.write("[merge-on-commit] " + label + ": " + paths.join(", ") + "\n");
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
    } else {
      lines.push("Merged-Stale: " + pending.paths.join(", "));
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
