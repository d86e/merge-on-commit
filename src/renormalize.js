import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { blobText, hasConflictMarkers, headBlob, headMode } from "./base.js";
import { detectFormatter, formatText, normalizeWhitespace } from "./format.js";
import { git, out } from "./git.js";
import { hasConflictHunks, unionImports } from "./imports.js";
import { run } from "./run.js";

/** Per-file retry budget and whole-pass budget, both overridable for tests. */
export const DEFAULT_FILE_TIMEOUT_MS = 5000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 15000;

function envMs(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function retryTimeouts() {
  return {
    perFile: envMs("MOC_RENORMALIZE_FILE_TIMEOUT_MS", DEFAULT_FILE_TIMEOUT_MS),
    total: envMs("MOC_RENORMALIZE_TOTAL_TIMEOUT_MS", DEFAULT_TOTAL_TIMEOUT_MS),
  };
}

/** Blob id of a path inside a tree, or null. */
function treeBlob(repo, tree, file) {
  const result = git(["rev-parse", tree + ":" + file], { cwd: repo.top, allowFail: true });
  return result.stdout.trim() || null;
}

/** Dominant line ending of a text, so a rewrite does not flip a CRLF file to LF. */
export function dominantEol(text) {
  const source = String(text || "");
  const crlf = (source.match(/\r\n/g) || []).length;
  const lf = (source.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? "\r\n" : "\n";
}

/**
 * Re-run the three-way merge ourselves with git merge-file on the given texts.
 * Returns { ok, text } on a clean merge and { ok:false } when markers remain.
 * git merge-file exit codes: 0 clean, 1 conflicts, >1 error.
 */
export function mergeTexts(repo, { ours, base, theirs, timeoutMs }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-merge-"));
  try {
    const oursFile = path.join(dir, "ours");
    const baseFile = path.join(dir, "base");
    const theirsFile = path.join(dir, "theirs");
    fs.writeFileSync(oursFile, ours);
    fs.writeFileSync(baseFile, base);
    fs.writeFileSync(theirsFile, theirs);
    const result = run(
      "git",
      ["merge-file", "-p", "-L", "ours", "-L", "base", "-L", "theirs", oursFile, baseFile, theirsFile],
      { cwd: repo.top, timeoutMs },
    );
    if (result.timedOut) return { ok: false, timedOut: true };
    return { ok: result.status === 0, text: result.stdout };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readTreeFile(repo, tree, file) {
  const blob = treeBlob(repo, tree, file);
  return blob ? { blob, text: blobText(repo, blob) } : null;
}

/**
 * Re-normalize and retry one conflicted file.
 *
 * Order:
 *   1. import union on the committed marker text (cheap, no formatter needed);
 *   2. paint all three sides with the repository's formatter (or conservative
 *      whitespace normalization when no formatter is installed) and merge-file them;
 *   3. when the retry still conflicts but the import union already resolved some
 *      hunks, keep that partial improvement.
 *
 * Returns { text, resolved, note }; text === null means "keep the markers".
 */
export function retryOne(repo, file, context) {
  const { formatter, deadline } = context;
  const remaining = () => Math.max(0, deadline - Date.now());

  const union = unionImports(file.markerText);
  if (union.changed && !hasConflictHunks(union.text)) {
    return { text: union.text, resolved: true, note: { action: "import-union", hunks: union.hunks } };
  }

  const sides = { ours: file.oursText, base: file.baseText, theirs: file.theirsText };
  let formatted = false;
  if (formatter) {
    const results = {};
    for (const key of ["ours", "base", "theirs"]) {
      const budget = remaining();
      if (budget <= 0) {
        results[key] = null;
        break;
      }
      const formattedText = formatText(repo, formatter, file.path, sides[key], { timeoutMs: budget });
      if (!formattedText.ok) {
        results[key] = null;
        break;
      }
      results[key] = formattedText.text.replace(/\r\n?/g, "\n");
    }
    if (results.ours !== null && results.base !== null && results.theirs !== null) {
      Object.assign(sides, results);
      formatted = true;
    }
  }
  if (!formatted) {
    for (const key of ["ours", "base", "theirs"]) sides[key] = normalizeWhitespace(sides[key]).text;
  }
  if (remaining() <= 0) {
    return { text: union.changed ? union.text : null, resolved: false, note: { action: "timeout" } };
  }

  const merged = mergeTexts(repo, { ...sides, timeoutMs: remaining() });
  if (merged.timedOut) {
    return { text: union.changed ? union.text : null, resolved: false, note: { action: "timeout" } };
  }
  if (merged.ok) {
    let text = merged.text;
    if (dominantEol(file.oursText) === "\r\n") text = text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
    const formatterLabel = formatted && formatter ? formatter.kind : "whitespace";
    return { text, resolved: true, note: { action: formatterLabel + "-merge", formatter: formatterLabel } };
  }
  if (union.changed) {
    return {
      text: union.text,
      resolved: false,
      note: {
        action: "import-union-partial",
        hunks: union.hunks,
        resolvedHunks: union.resolvedHunks,
        unresolvedHunks: union.unresolvedHunks,
      },
    };
  }
  return { text: null, resolved: false, note: { action: "still-conflicted", formatter: formatter ? formatter.kind : "whitespace" } };
}

/** Replace a set of blobs in one tree through a throwaway index. */
function replaceBlobs(repo, tree, replacements) {
  const indexFile = path.join(repo.stateDir, "index-renorm-" + process.pid + "-" + crypto.randomBytes(4).toString("hex"));
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    git(["read-tree", tree], { cwd: repo.top, env });
    const args = ["update-index", "--add"];
    for (const entry of replacements) args.push("--cacheinfo", entry.mode + "," + entry.blob + "," + entry.path);
    git(args, { cwd: repo.top, env });
    return out(["write-tree"], { cwd: repo.top, env });
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

/**
 * After merge-tree produced a conflicted tree, try to turn it into a clean tree:
 * only conflicted paths are considered, each file gets at most the per-file budget
 * and the whole pass at most the total budget. Any failure keeps the original
 * markers (the caller's merge is unchanged); this function never throws.
 */
export function retryConflictedMerge(repo, merge, options = {}) {
  const timeouts = retryTimeouts();
  const perFileBudget = options.perFileTimeoutMs || timeouts.perFile;
  const totalBudget = options.totalTimeoutMs || timeouts.total;
  const deadline = Date.now() + totalBudget;
  const replacements = [];
  const notes = [];
  let formatter = null;
  try {
    formatter = detectFormatter(repo);
  } catch {
    formatter = null;
  }

  for (const entry of merge.stale) {
    if (Date.now() >= deadline) {
      notes.push({ path: "*", action: "timeout", detail: "total retry budget exhausted" });
      break;
    }
    try {
      const merged = readTreeFile(repo, merge.merged, entry.path);
      if (!merged || !hasConflictMarkers(merged.text) || merged.text.includes("\u0000")) continue;
      const oursBlob = headBlob(repo, entry.path);
      const staged = readTreeFile(repo, merge.staged, entry.path);
      if (!oursBlob || !staged) continue;
      const fileDeadline = Math.min(deadline, Date.now() + perFileBudget);
      const result = retryOne(
        repo,
        {
          path: entry.path,
          markerText: merged.text,
          oursText: blobText(repo, oursBlob),
          baseText: blobText(repo, entry.base),
          theirsText: staged.text,
        },
        { formatter, deadline: fileDeadline },
      );
      notes.push({ path: entry.path, ...result.note });
      if (result.text !== null && result.text !== merged.text) {
        const blob = out(["hash-object", "-w", "--stdin"], { cwd: repo.top, input: result.text });
        replacements.push({ path: entry.path, blob, mode: headMode(repo, entry.path) });
      }
    } catch (error) {
      // Fail open per file: keep the committed markers for this path.
      notes.push({ path: entry.path, action: "error", detail: error && error.message ? error.message : String(error) });
    }
  }

  if (replacements.length === 0) {
    return { tree: merge.merged, conflicted: merge.conflicted, replacements: [], notes };
  }
  try {
    const tree = replaceBlobs(repo, merge.merged, replacements);
    const conflicted = merge.stale.some((entry) => {
      const file = readTreeFile(repo, tree, entry.path);
      return Boolean(file && hasConflictMarkers(file.text));
    });
    return { tree, conflicted, replacements: replacements.map((entry) => entry.path), notes };
  } catch (error) {
    return {
      tree: merge.merged,
      conflicted: merge.conflicted,
      replacements: [],
      notes: [{ path: "*", action: "error", detail: error && error.message ? error.message : String(error) }],
    };
  }
}
