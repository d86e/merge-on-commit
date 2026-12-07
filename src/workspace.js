import fs from "node:fs";
import path from "node:path";
import { git, out } from "./git.js";

function short(sha) {
  return String(sha || "").slice(0, 8);
}

function subject(repo, sha) {
  return git(["show", "-s", "--format=%s", sha], { cwd: repo.top, allowFail: true }).stdout.trim();
}

function isMergeCommit(repo, sha) {
  const parents = out(["rev-list", "--parents", "-n", "1", sha], { cwd: repo.top }).trim().split(/\s+/);
  return parents.length > 2;
}

/**
 * Minimal reader for the only part of pnpm-workspace.yaml this tool needs: the
 * packages: list. No YAML dependency. Handles quoted/unquoted list items, an
 * inline [a, b] list, comments, and stops at the next top-level key.
 */
export function parseWorkspaceManifest(text) {
  const patterns = [];
  let inPackages = false;
  for (const raw of String(text === undefined || text === null ? "" : text).split(/\r?\n/)) {
    const line = raw.replace(/^\s*#.*$/, "").replace(/\s+#.*$/, "");
    if (!inPackages) {
      const block = line.match(/^\s*packages\s*:\s*$/);
      if (block) {
        inPackages = true;
        continue;
      }
      const inline = line.match(/^\s*packages\s*:\s*\[(.*)\]\s*$/);
      if (inline) {
        for (const part of inline[1].split(",")) {
          const value = part.trim().replace(/^["']|["']$/g, "");
          if (value) patterns.push(value);
        }
      }
      continue;
    }
    const item = line.match(/^\s*-\s*(.+?)\s*$/);
    if (item) {
      let value = item[1].trim();
      if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
        value = value.slice(1, -1);
      }
      if (value) patterns.push(value);
      continue;
    }
    if (line.trim() === "") continue;
    if (/^\S/.test(line)) break; // the next top-level key ends the packages block
    break;
  }
  return patterns;
}

/** Glob for workspace paths: * is one segment, ** is any number of segments. */
export function globToRegExp(pattern) {
  const cleaned = String(pattern).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  let source = "^";
  for (let index = 0; index < cleaned.length; index++) {
    const char = cleaned[index];
    if (char === "*") {
      if (cleaned[index + 1] === "*") {
        source += ".*";
        index += 1;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    source += char.replace(/[.+^$()|[\]\\?{}]/g, "\\$&");
  }
  return new RegExp(source + "$");
}

const SKIP_DIRS = new Set([".git", "node_modules", ".hg", ".svn"]);

function collectPackageDirs(repo, maxDepth = 8) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    if (fs.existsSync(path.join(dir, "package.json"))) found.push(dir);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(repo.top, 0);
  return found;
}

/** Expand the workspace globs into { name, dir } packages, longest dir last. */
export function expandWorkspace(repo, patterns) {
  const includes = patterns.filter((pattern) => !pattern.startsWith("!")).map(globToRegExp);
  const excludes = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => globToRegExp(pattern.slice(1)));
  const packages = [];
  for (const dir of collectPackageDirs(repo)) {
    const rel = path.relative(repo.top, dir).split(path.sep).join("/");
    if (!includes.some((pattern) => pattern.test(rel))) continue;
    if (excludes.some((pattern) => pattern.test(rel))) continue;
    let name = path.basename(dir) || ".";
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      if (pkg && typeof pkg.name === "string" && pkg.name !== "") name = pkg.name;
    } catch {
      // a package.json we cannot read still has a usable directory name
    }
    packages.push({ name, dir: rel, abs: dir });
  }
  packages.sort((a, b) => a.dir.length - b.dir.length || (a.dir < b.dir ? -1 : 1));
  return packages;
}

/**
 * A usable pnpm workspace: pnpm-workspace.yaml with at least one pattern that
 * resolves to at least one package. Returns null (and callers fall back to the
 * commit layer) otherwise.
 */
export function detectWorkspace(repo) {
  for (const name of ["pnpm-workspace.yaml", "pnpm-workspace.yml"]) {
    const file = path.join(repo.top, name);
    if (!fs.existsSync(file)) continue;
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const patterns = parseWorkspaceManifest(text);
    if (patterns.length === 0) return null;
    const packages = expandWorkspace(repo, patterns);
    if (packages.length === 0) return null;
    return { file: path.relative(repo.top, file).split(path.sep).join("/"), patterns, packages };
  }
  return null;
}

/** Paths changed by one commit (forward slashes), or null when git cannot tell. */
export function changedPaths(repo, sha) {
  const result = git(["show", "--format=", "--name-only", "--no-renames", "-z", sha], {
    cwd: repo.top,
    allowFail: true,
  });
  if (result.status !== 0) return null;
  return result.stdout
    .split("\u0000")
    .map((entry) => entry.replace(/^\n+/, ""))
    .filter(Boolean);
}

/** Map one commit to the workspace packages its changed paths fall into. */
export function mapCommitToPackages(repo, workspace, sha) {
  const paths = changedPaths(repo, sha);
  if (paths === null) return { paths: [], packages: [], unmatched: [], unknown: true };
  const byName = new Map();
  const unmatched = [];
  for (const file of paths) {
    let best = null;
    for (const pkg of workspace.packages) {
      if (pkg.dir === "" || file === pkg.dir || file.startsWith(pkg.dir + "/")) {
        if (!best || pkg.dir.length > best.dir.length) best = pkg;
      }
    }
    if (best) byName.set(best.name, best);
    else unmatched.push(file);
  }
  const packages = [...byName.values()].sort((a, b) => a.dir.length - b.dir.length || (a.dir < b.dir ? -1 : 1));
  return { paths, packages, unmatched, unknown: false };
}

/**
 * Layer the range by pnpm workspace module.
 *
 * Consecutive commits that map to the same single package become one batch.
 * A commit touching no workspace package becomes a (root) batch (consecutive root
 * commits group together). A commit touching several packages is cross-package and
 * is handled conservatively: it gets its own batch and the batch tests every touched
 * package. Merge commits are excluded from batches and reported as skipped.
 */
export function groupCommitsByModule(repo, workspace, commits) {
  const batches = [];
  const skipped = [];
  for (const sha of commits) {
    if (isMergeCommit(repo, sha)) {
      skipped.push({ sha, short: short(sha), subject: subject(repo, sha), reason: "merge commit (not replayed)" });
      continue;
    }
    const mapping = mapCommitToPackages(repo, workspace, sha);
    const entry = {
      sha,
      short: short(sha),
      subject: subject(repo, sha),
      packages: mapping.packages.map((pkg) => pkg.name),
      unmatched: mapping.unmatched,
      unknown: mapping.unknown,
    };
    const cross = mapping.packages.length > 1;
    const root = mapping.packages.length === 0;
    const key = cross ? "cross:" + sha : root ? "(root)" : mapping.packages[0].name;
    const last = batches[batches.length - 1];
    if (!cross && last && last.key === key && !last.cross) {
      last.commits.push(entry);
      for (const file of mapping.unmatched) if (!last.unmatched.includes(file)) last.unmatched.push(file);
      continue;
    }
    batches.push({
      key,
      index: batches.length + 1,
      packages: mapping.packages.map((pkg) => ({ name: pkg.name, dir: pkg.dir })),
      commits: [entry],
      cross,
      root,
      unmatched: [...mapping.unmatched],
      unknown: mapping.unknown,
    });
  }
  return { batches, skipped };
}
