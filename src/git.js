import { spawnSync } from "node:child_process";

/**
 * Run git and return { status, stdout, stderr }.
 * Throws on spawn failure, or on a non-zero exit unless allowFail is set.
 */
export function git(args, { cwd, env, input, allowFail = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!allowFail && result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error("git " + args.join(" ") + " failed (exit " + result.status + ")" + (detail ? ": " + detail : ""));
  }
  return result;
}

/** Run git and return trimmed stdout. */
export function out(args, opts) {
  return git(args, opts).stdout.trim();
}

/** Run git and return true when it exits 0. */
export function ok(args, opts) {
  return git(args, { ...opts, allowFail: true }).status === 0;
}

/** True when the repository has at least one commit. */
export function hasHead(cwd) {
  return ok(["rev-parse", "--verify", "--quiet", "HEAD"], { cwd });
}
