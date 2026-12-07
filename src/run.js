import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Run one external command with an optional timeout. Never throws: captures
 * spawn errors, non-zero exits and timeouts so callers can fail open.
 */
export function run(command, args, { cwd, input, timeoutMs = 0, env } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    input,
    encoding: "utf8",
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    env: env ? { ...process.env, ...env } : process.env,
  });
  const timedOut = Boolean(result.error && (result.error.code === "ETIMEDOUT" || result.signal));
  if (result.error && !timedOut) {
    return { ok: false, status: null, stdout: "", stderr: "", timedOut: false, error: result.error };
  }
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    timedOut,
    error: timedOut ? result.error : null,
  };
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Find an executable the way a repo-local install would be found: the
 * repository node_modules/.bin first, then PATH. Returns an absolute path or null.
 */
export function findExecutable(repo, name) {
  const local = path.join(repo.top, "node_modules", ".bin", name);
  if (isExecutable(local)) return local;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Last lines of a command, for one-line failure reasons in a report. */
export function tail(text, lines = 12, maxChars = 4000) {
  const all = String(text || "").replace(/\s+$/, "").split("\n");
  return all.slice(Math.max(0, all.length - lines)).join("\n").slice(-maxChars);
}
