import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, out } from "./git.js";
import { findExecutable, run, tail } from "./run.js";

/** How long one test command may take while replaying a commit. */
export const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;
const PICK_TIMEOUT_MS = 2 * 60 * 1000;

function short(sha) {
  return String(sha || "").slice(0, 8);
}

function resolveCommit(repo, ref) {
  const result = git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd: repo.top, allowFail: true });
  const sha = result.stdout.trim();
  if (result.status !== 0 || sha === "") throw new Error("cannot resolve " + ref);
  return sha;
}

/**
 * The range is the usual git range: every commit reachable from head but not from
 * base, oldest first (the order a rebase would replay).
 */
export function parseRange(repo, range) {
  const match = String(range || "").match(/^(.+)\.\.(.+)$/);
  if (!match) throw new Error("--range must look like <base>..<head>");
  const from = resolveCommit(repo, match[1]);
  const to = resolveCommit(repo, match[2]);
  const commits = out(["rev-list", "--reverse", from + ".." + to], { cwd: repo.top })
    .split("\n")
    .filter(Boolean);
  if (commits.length === 0) throw new Error("range " + range + " contains no commits");
  return { from, to, commits };
}

/** --onto must name a local branch: only a branch can be fast-forwarded. */
export function resolveTarget(repo, onto) {
  const commit = resolveCommit(repo, onto);
  const name = git(["rev-parse", "--symbolic-full-name", onto], { cwd: repo.top, allowFail: true }).stdout.trim();
  if (!name.startsWith("refs/heads/")) {
    throw new Error("--onto must name a local branch (got " + onto + "); the train fast-forwards that branch");
  }
  return { commit, ref: name, branch: name.slice("refs/heads/".length) };
}

function subject(repo, sha) {
  return git(["show", "-s", "--format=%s", sha], { cwd: repo.top, allowFail: true }).stdout.trim();
}

function isMergeCommit(repo, sha) {
  const parents = out(["rev-list", "--parents", "-n", "1", sha], { cwd: repo.top }).trim().split(/\s+/);
  return parents.length > 2;
}

/** Where the test command comes from: --test override, pnpm, or a clear skip. */
export function resolveTestPlan(repo, testCommand) {
  if (testCommand) return { kind: "custom", command: testCommand, label: "custom: " + testCommand };
  const pnpm = findExecutable(repo, "pnpm");
  if (!pnpm) {
    return {
      kind: "skip",
      label: "skipped: pnpm not found",
      reason: "pnpm not found; pass --test \"<command>\" to run tests while replaying",
    };
  }
  return { kind: "pnpm", command: pnpm, label: "pnpm --filter ...[<commit>] test" };
}

function pickCommit(worktree, config, sha) {
  const result = run("git", [...config, "cherry-pick", sha], { cwd: worktree, timeoutMs: PICK_TIMEOUT_MS });
  const output = result.stdout + "\n" + result.stderr;
  if (result.ok) return { ok: true };
  return {
    ok: false,
    timedOut: result.timedOut,
    empty: /empty/i.test(output) && /cherry-pick/i.test(output),
    detail: tail(output, 12),
  };
}

/** Reset the throwaway worktree to a known commit, leaving no cherry-pick state. */
function resetWorktree(worktree, config, sha) {
  run("git", [...config, "cherry-pick", "--abort"], { cwd: worktree, timeoutMs: 30000 });
  run("git", [...config, "cherry-pick", "--quit"], { cwd: worktree, timeoutMs: 30000 });
  run("git", [...config, "reset", "--hard", sha], { cwd: worktree, timeoutMs: 30000 });
  run("git", [...config, "clean", "-fd"], { cwd: worktree, timeoutMs: 30000 });
}

function conflictPaths(detail) {
  const paths = [];
  const pattern = /CONFLICT \([^)]+\): (?:Merge conflict in |.+?: )?(\S.*)$/gm;
  let match;
  while ((match = pattern.exec(detail)) !== null) {
    const value = match[1].trim();
    if (value && !paths.includes(value)) paths.push(value);
  }
  return paths;
}

function runTests(plan, worktree, headBefore, timeoutMs) {
  if (plan.kind === "skip") return { ok: true, skipped: plan.reason, label: plan.label };
  if (plan.kind === "custom") {
    const result = run("/bin/sh", ["-c", plan.command], { cwd: worktree, timeoutMs });
    return {
      ok: result.ok,
      label: plan.label,
      detail: result.ok ? "" : tail(result.stdout + "\n" + result.stderr, 20),
    };
  }
  const filter = "...[" + headBefore + "]";
  const label = "pnpm --filter " + filter + " test";
  const result = run(plan.command, ["--filter", filter, "test"], { cwd: worktree, timeoutMs });
  return { ok: result.ok, label, detail: result.ok ? "" : tail(result.stdout + "\n" + result.stderr, 20) };
}

function firstLine(text) {
  return (String(text || "").trim().split("\n")[0] || "").slice(0, 200);
}

/** Worktree path currently holding a branch ref, or null. */
function branchWorktree(repo, ref) {
  const raw = git(["worktree", "list", "--porcelain"], { cwd: repo.top, allowFail: true }).stdout;
  let worktree = null;
  for (const line of raw.split("\n")) {
    if (line.startsWith("worktree ")) worktree = line.slice("worktree ".length);
    else if (line.startsWith("branch ") && line.slice("branch ".length) === ref) return worktree;
  }
  return null;
}

/**
 * Fast-forward the target branch to the accumulated replay result. When the branch
 * is checked out somewhere, the merge runs in that worktree so its index and files
 * follow; otherwise the ref is updated with an old-value compare-and-swap.
 */
function fastForward(repo, target, oldHead, newHead) {
  if (newHead === oldHead) return { updated: false, branch: target.branch };
  const checkedOut = branchWorktree(repo, target.ref);
  if (checkedOut) {
    const result = run("git", ["merge", "--ff-only", newHead], { cwd: checkedOut, timeoutMs: 60000 });
    if (!result.ok) throw new Error("fast-forward merge failed: " + tail(result.stderr || result.stdout, 5));
    return { updated: true, branch: target.branch, worktree: checkedOut };
  }
  const result = git(["update-ref", target.ref, newHead, oldHead], { cwd: repo.top, allowFail: true });
  if (result.status !== 0) {
    const current = git(["rev-parse", "--verify", "--quiet", target.ref], { cwd: repo.top, allowFail: true }).stdout.trim();
    throw new Error(
      "cannot fast-forward " + target.branch + ": it moved from " + short(oldHead) + " to " + short(current),
    );
  }
  return { updated: true, branch: target.branch, worktree: null };
}

/**
 * Merge train: replay every commit in range onto a target branch inside a temporary
 * worktree, running the affected tests after each commit. Commits whose replay or
 * tests fail are ejected (worktree reset, nothing lands for them) and the train
 * continues; everything that passed is fast-forwarded onto the target at the end.
 * The temporary worktree is always removed, so a failure never leaves a half-merge
 * state behind.
 */
export function runTrain(repo, { onto, range, testCommand = null, testTimeoutMs = DEFAULT_TEST_TIMEOUT_MS } = {}) {
  const target = resolveTarget(repo, onto);
  const parsed = parseRange(repo, range);
  const plan = resolveTestPlan(repo, testCommand);
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "moc-train-"));
  const hooksDir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-train-hooks-"));
  const pickConfig = ["-c", "core.hooksPath=" + hooksDir];
  const report = {
    onto: target.branch,
    range: String(range),
    tests: plan.label,
    note: plan.kind === "skip" ? plan.reason : null,
    entries: [],
    merged: [],
    ejected: [],
    skipped: [],
    fastForward: null,
    headBefore: target.commit,
    headAfter: target.commit,
  };

  try {
    const add = git(["worktree", "add", "--detach", worktree, target.commit], { cwd: repo.top, allowFail: true });
    if (add.status !== 0) throw new Error("cannot create the temporary worktree: " + tail(add.stderr, 5));

    for (const sha of parsed.commits) {
      const entry = { sha, short: short(sha), subject: subject(repo, sha), result: "skipped", reason: null, tests: null };
      if (isMergeCommit(repo, sha)) {
        entry.reason = "merge commit (not replayed)";
        report.skipped.push(entry);
        report.entries.push(entry);
        continue;
      }

      const headBefore = out(["rev-parse", "HEAD"], { cwd: worktree });
      const picked = pickCommit(worktree, pickConfig, sha);
      if (!picked.ok) {
        resetWorktree(worktree, pickConfig, headBefore);
        if (picked.timedOut) {
          entry.result = "ejected";
          entry.reason = "cherry-pick timed out";
        } else if (picked.empty) {
          entry.reason = "empty patch";
        } else {
          const paths = conflictPaths(picked.detail);
          entry.result = "ejected";
          entry.reason = "conflict" + (paths.length > 0 ? ": " + paths.join(", ") : "");
        }
        if (entry.result === "ejected") report.ejected.push(entry);
        else report.skipped.push(entry);
        report.entries.push(entry);
        continue;
      }

      const tests = runTests(plan, worktree, headBefore, testTimeoutMs);
      if (!tests.ok) {
        resetWorktree(worktree, pickConfig, headBefore);
        entry.result = "ejected";
        entry.reason = "tests failed" + (firstLine(tests.detail) ? ": " + firstLine(tests.detail) : "");
        entry.detail = tests.detail;
        report.ejected.push(entry);
        report.entries.push(entry);
        continue;
      }

      entry.result = "merged";
      entry.tests = tests.skipped ? "skipped: " + tests.skipped : tests.label;
      report.merged.push(entry);
      report.entries.push(entry);
    }

    report.headAfter = report.merged.length > 0 ? out(["rev-parse", "HEAD"], { cwd: worktree }) : target.commit;
    report.fastForward = fastForward(repo, target, target.commit, report.headAfter);
    return report;
  } finally {
    run("git", ["worktree", "remove", "--force", worktree], { cwd: repo.top, timeoutMs: 60000 });
    fs.rmSync(worktree, { recursive: true, force: true });
    run("git", ["worktree", "prune"], { cwd: repo.top, timeoutMs: 30000 });
    fs.rmSync(hooksDir, { recursive: true, force: true });
  }
}

/** Render the train report as the CLI prints it. */
export function renderTrainReport(report) {
  const lines = [];
  lines.push("merge train: " + report.range + " onto " + report.onto);
  for (const entry of report.entries) {
    const label = entry.result.padEnd(7);
    let line = "  " + label + " " + entry.short + " " + entry.subject;
    if (entry.result === "merged" && entry.tests) line += " (tests: " + entry.tests + ")";
    if (entry.result !== "merged" && entry.reason) line += ": " + entry.reason;
    lines.push(line);
  }
  lines.push("tests: " + report.tests);
  if (report.note) lines.push("note: " + report.note);
  if (report.fastForward && report.fastForward.updated) {
    lines.push("fast-forward: " + report.onto + " -> " + short(report.headAfter));
  } else {
    lines.push("fast-forward: nothing to merge");
  }
  lines.push(
    "merged " + report.merged.length + ", ejected " + report.ejected.length + ", skipped " + report.skipped.length,
  );
  return lines.join("\n");
}
