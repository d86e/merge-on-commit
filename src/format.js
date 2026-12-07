import fs from "node:fs";
import path from "node:path";
import { findExecutable, run } from "./run.js";

/** Files that make a repository opt into prettier. */
export const PRETTIER_CONFIGS = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.toml",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.ts",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
];

/** Files that make a repository opt into eslint. */
export const ESLINT_CONFIGS = [
  ".eslintrc",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.mjs",
  "eslint.config.js",
  "eslint.config.cjs",
  "eslint.config.mjs",
  "eslint.config.ts",
];

function hasAnyConfig(repo, names) {
  return names.some((name) => fs.existsSync(path.join(repo.top, name)));
}

function hasPackageField(repo, field) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repo.top, "package.json"), "utf8"));
    return Boolean(pkg) && typeof pkg === "object" && Object.prototype.hasOwnProperty.call(pkg, field);
  } catch {
    return false;
  }
}

/**
 * Which formatter the repository asks for: prettier when it is configured and its
 * binary is installed, then eslint when it is configured and installed. When
 * neither is usable (no config, or config but no local binary) the caller falls
 * back to conservative whitespace normalization. Zero new dependencies: only
 * whatever the repository already has in node_modules/.bin or on PATH is used.
 */
export function detectFormatter(repo) {
  if (hasAnyConfig(repo, PRETTIER_CONFIGS) || hasPackageField(repo, "prettier")) {
    const command = findExecutable(repo, "prettier");
    if (command) return { kind: "prettier", command };
  }
  if (hasAnyConfig(repo, ESLINT_CONFIGS) || hasPackageField(repo, "eslintConfig")) {
    const command = findExecutable(repo, "eslint");
    if (command) return { kind: "eslint", command };
  }
  return null;
}

/**
 * Conservative whitespace normalization used when no formatter is available.
 * Only changes that cannot alter program semantics: CRLF/CR become LF, trailing
 * spaces and tabs on each line are removed, and a single final newline is kept.
 * The original dominant line ending is restored by the caller.
 */
export function normalizeWhitespace(text) {
  const source = String(text === undefined || text === null ? "" : text);
  const crlf = (source.match(/\r\n/g) || []).length;
  const lf = (source.match(/(?<!\r)\n/g) || []).length;
  const eol = crlf > lf ? "\r\n" : "\n";
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const body = lines.map((line) => line.replace(/[ \t]+$/, ""));
  while (body.length > 0 && body[body.length - 1] === "") body.pop();
  return { text: body.length === 0 ? "" : body.join("\n") + "\n", eol };
}

/**
 * Format one text with the detected formatter, bounded by timeoutMs.
 * Returns { ok, text } and never throws; an unavailable or failing formatter is
 * reported as ok:false so the caller can fall back to whitespace normalization.
 */
export function formatText(repo, formatter, file, text, { timeoutMs = 0 } = {}) {
  if (!formatter) return { ok: false, reason: "no-formatter" };
  if (formatter.kind === "prettier") {
    const result = run(formatter.command, ["--stdin-filepath", file], { cwd: repo.top, input: text, timeoutMs });
    if (result.timedOut) return { ok: false, reason: "timeout" };
    if (!result.ok) return { ok: false, reason: "prettier-failed" };
    return { ok: true, text: result.stdout };
  }
  if (formatter.kind === "eslint") {
    const result = run(
      formatter.command,
      ["--stdin", "--stdin-filename", file, "--fix-dry-run", "--format", "json"],
      { cwd: repo.top, input: text, timeoutMs },
    );
    if (result.timedOut) return { ok: false, reason: "timeout" };
    try {
      const parsed = JSON.parse(result.stdout);
      const entry = Array.isArray(parsed) ? parsed[0] : null;
      if (entry && typeof entry.output === "string") return { ok: true, text: entry.output };
    } catch {
      // fall through to the failure result below
    }
    return { ok: false, reason: "eslint-failed" };
  }
  return { ok: false, reason: "unknown-formatter" };
}
