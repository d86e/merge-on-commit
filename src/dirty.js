import { git } from "./git.js";

/**
 * Pre-commit hygiene gate, dependency-free and millisecond-scale:
 *
 * 1. "git diff --cached --check" on the staged content: leftover conflict markers
 *    refuse the commit (whitespace warnings are advisory only: real project docs often
 *    carry trailing spaces, and a first baseline commit must never be blocked by them).
 * 2. untracked, non-ignored junk in the working tree (logs, temp files, editor
 *    leftovers, .DS_Store, .orig/.rej/.bak) is listed and refuses the commit too.
 *
 * MOC_CHECK_DISABLE=1 turns both checks off; MOC_JUNK_ALLOW lists exceptions (comma
 * separated patterns, or a JSON array). Every internal error is fail-open.
 */
export const DEFAULT_JUNK_PATTERNS = [
  "*.log",
  "*.tmp",
  "temp.*",
  "test.log",
  "temp.json",
  "*.orig",
  "*.rej",
  "*.bak",
  ".DS_Store",
];

const DISABLE_ENV = "MOC_CHECK_DISABLE";
const ALLOW_ENV = "MOC_JUNK_ALLOW";

/** Split MOC_JUNK_ALLOW: JSON array when it parses as one, otherwise commas. */
export function junkAllowList(env = process.env) {
  const raw = env && env[ALLOW_ENV] ? String(env[ALLOW_ENV]).trim() : "";
  if (raw === "") return [];
  let values = null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) values = parsed;
  } catch {
    values = null;
  }
  if (values === null) values = raw.split(",");
  return values
    .map((value) => String(value).trim())
    .filter((value) => value !== "");
}

/** globToRegExp: * is one path segment, ** crosses segments, ? is one character. */
function globToRegExp(pattern) {
  let source = "^";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:[^/]+/)*";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    if (".+^$()|[]{}\\".includes(char)) source += "\\" + char;
    else source += char;
  }
  return new RegExp(source + "$");
}

/**
 * A junk path matches a pattern either as its repository-relative path or as its
 * basename, so "*.log" covers "logs/app.log" and ".DS_Store" covers any nested one.
 */
export function matchesJunk(file, patterns) {
  const target = String(file).replace(/\\/g, "/");
  const base = target.split("/").pop() || target;
  for (const pattern of patterns) {
    if (pattern === "") continue;
    try {
      const regex = globToRegExp(pattern);
      if (regex.test(target) || regex.test(base)) return true;
    } catch {
      // a bad user pattern must not break the check
    }
  }
  return false;
}

function countCheckFiles(output) {
  const files = [];
  for (const line of String(output).split("\n")) {
    const match = line.match(/^(.+?):\d+: /);
    if (match && !files.includes(match[1])) files.push(match[1]);
  }
  return files;
}

/** Hive's own state may legitimately contain conflict markers (learned lessons do). */
const CHECK_EXCLUDED = [":(exclude).hive/**"];

/** Run "git diff --cached --check"; block only leftover conflict markers outside .hive. */
export function stagedIssues(repo, { run = git } = {}) {
  const result = run(["diff", "--cached", "--check", "--", ".", ...CHECK_EXCLUDED], { cwd: repo.top, allowFail: true });
  const raw = String(result.stdout || "").trim();
  const lines = raw.split("\n").filter((line) => /leftover conflict marker/.test(line));
  const output = lines.join("\n").trim();
  return { output, files: countCheckFiles(output) };
}

/** Untracked, non-ignored paths that look like junk (MOC_JUNK_ALLOW excepted). */
export function untrackedJunk(repo, { env = process.env, run = git } = {}) {
  const listed = run(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: repo.top });
  const paths = String(listed.stdout || "")
    .split("\u0000")
    .filter(Boolean);
  const allow = junkAllowList(env);
  return paths.filter((file) => !String(file).replace(/\\/g, "/").startsWith(".hive/")
    && matchesJunk(file, DEFAULT_JUNK_PATTERNS) && !matchesJunk(file, allow));
}

/**
 * Run both checks. Returns { ok, disabled, files, output, junk }.
 * Throws on an internal failure; the caller fails open.
 */
export function checkDirty(repo, { env = process.env, run = git } = {}) {
  if (env && env[DISABLE_ENV] === "1") return { ok: true, disabled: true, files: [], output: "", junk: [] };
  const staged = stagedIssues(repo, { run });
  const junk = untrackedJunk(repo, { env, run });
  return {
    ok: staged.output === "" && junk.length === 0,
    disabled: false,
    files: staged.files,
    output: staged.output,
    junk,
  };
}

/**
 * Fail-open wrapper for the hook: an exception in the dirty check must never block a
 * commit and must not skip the merge work either, so it degrades to a note.
 */
export function checkDirtySafely(repo, { env = process.env, run = git } = {}) {
  try {
    return checkDirty(repo, { env, run });
  } catch (error) {
    return {
      ok: true,
      skipped: true,
      error: error && error.message ? error.message : String(error),
      disabled: false,
      files: [],
      output: "",
      junk: [],
    };
  }
}

/** The multi-line stderr report for a refused commit. */
export function renderDirtyFailure(report) {
  const lines = ["[merge-on-commit] dirty check refused the commit"];
  if (report.output) {
    lines.push("  staged content problems (git diff --cached --check):");
    for (const line of report.output.split("\n")) lines.push("    " + line);
    if (report.files.length > 0) lines.push("  affected files: " + report.files.join(", "));
  }
  if (report.junk.length > 0) {
    lines.push("  untracked junk in the working tree:");
    for (const file of report.junk) lines.push("    " + file);
  }
  lines.push(
    "  fix: remove the leftover conflict markers, delete or gitignore the junk files, or list exceptions in MOC_JUNK_ALLOW; set MOC_CHECK_DISABLE=1 to bypass this check.",
  );
  return lines.join("\n") + "\n";
}