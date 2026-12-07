/**
 * Import/require conflict union for TypeScript and JavaScript.
 *
 * Only conflict hunks whose two sides are made of single-line import/require
 * statements (plus comments and blank lines) are touched: both sides are merged
 * into one deduplicated list. Nothing is deleted and other hunks are left byte for
 * byte, so applying it to a file that still contains other conflicts cannot lose
 * an import. Single-line statements only: a multi-line import makes the hunk
 * ineligible and it stays untouched.
 */

const START = /^<<<<<<< /;
const BASE = /^\|\|\|\|\|\|\| /;
const SEPARATOR = /^=======\s*$/;
const END = /^>>>>>>> /;

const IMPORT_PATTERNS = [
  /^\s*import\s+(?:[^'"]*?\s+from\s+)?["'][^"']+["']\s*;?\s*$/,
  /^\s*export\s+(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s+from\s+["'][^"']+["']\s*;?\s*$/,
  /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*require\(\s*["'][^"']+["']\s*\)\s*;?\s*$/,
  /^\s*(?:const|let|var)\s*\{[^}]*\}\s*=\s*require\(\s*["'][^"']+["']\s*\)\s*;?\s*$/,
];

export function isImportLike(line) {
  return IMPORT_PATTERNS.some((pattern) => pattern.test(line));
}

export function isCommentLike(line) {
  const trimmed = line.trim();
  if (trimmed === "") return true;
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.endsWith("*/");
}

/**
 * Conflict hunks as line ranges. Handles plain markers and diff3 ones (the base
 * section between ||||||| and ======= is skipped). Hunks are returned in file
 * order; ranges are half-open.
 */
export function parseConflictHunks(lines) {
  const hunks = [];
  let start = -1;
  let base = -1;
  let separator = -1;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (START.test(line)) {
      start = index;
      base = -1;
      separator = -1;
      continue;
    }
    if (start === -1) continue;
    if (BASE.test(line) && separator === -1) {
      base = index;
      continue;
    }
    if (SEPARATOR.test(line) && separator === -1) {
      separator = index;
      continue;
    }
    if (END.test(line) && separator !== -1) {
      const oursEnd = base === -1 ? separator : base;
      hunks.push({
        start,
        base,
        separator,
        end: index,
        ours: lines.slice(start + 1, oursEnd),
        theirs: lines.slice(separator + 1, index),
      });
      start = -1;
      base = -1;
      separator = -1;
    }
  }
  return hunks;
}

function sideIsImportOnly(lines) {
  let imports = 0;
  for (const line of lines) {
    if (line.trim() === "") continue;
    if (isImportLike(line)) {
      imports += 1;
      continue;
    }
    if (isCommentLike(line)) continue;
    return false;
  }
  return imports > 0;
}

/**
 * Merge the two sides of one hunk into a deduplicated, order-stable import list.
 * Encounter order is preserved (ours first, then statements only theirs has),
 * because side-effect imports care about order; comments are kept and comments
 * shared by both sides appear once. Returns null when the hunk is not import-only
 * on both sides.
 */
export function unionImportHunk(ours, theirs) {
  if (!sideIsImportOnly(ours) || !sideIsImportOnly(theirs)) return null;
  const seen = new Set();
  const out = [];
  for (const line of [...ours, ...theirs]) {
    if (line.trim() === "") continue;
    const key = isImportLike(line) ? line.trim().replace(/\s+/g, " ") : "c:" + line.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/**
 * Replace every import-only conflict hunk in the text with its union. Returns the
 * new text plus counts, so a caller can report how many import conflicts were
 * resolved and how many conflicts are left for a human.
 */
export function unionImports(text) {
  const lines = String(text === undefined || text === null ? "" : text).split("\n");
  const hunks = parseConflictHunks(lines);
  let changed = false;
  let resolvedHunks = 0;
  for (let index = hunks.length - 1; index >= 0; index--) {
    const hunk = hunks[index];
    const merged = unionImportHunk(hunk.ours, hunk.theirs);
    if (merged === null) continue;
    lines.splice(hunk.start, hunk.end - hunk.start + 1, ...merged);
    changed = true;
    resolvedHunks += 1;
  }
  return { text: lines.join("\n"), changed, hunks: hunks.length, resolvedHunks, unresolvedHunks: hunks.length - resolvedHunks };
}

/** True when the text still carries at least one conflict hunk. */
export function hasConflictHunks(text) {
  const lines = String(text === undefined || text === null ? "" : text).split("\n");
  return parseConflictHunks(lines).length > 0;
}
