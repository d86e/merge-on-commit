import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, out } from "./git.js";
import { findExecutable, run, tail } from "./run.js";
import { detectWorkspace, groupCommitsByModule } from "./workspace.js";

/** How long one test command may take while replaying a commit. */
export const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;
const PICK_TIMEOUT_MS = 2 * 60 * 1000;

export const LAYERS = ["auto", "module", "commit"];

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

function firstLine(text) {
  return (String(text || "").trim().split("\n")[0] || "").slice(0, 200);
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

/**
 * The pnpm invocation for one module batch: every package in the batch is filtered
 * with the ... suffix (the package and its dependents), then test.
 */
export function batchTestArgs(packages) {
  const args = [];
  for (const pkg of packages) args.push("--filter", pkg.name + "...");
  args.push("test");
  return args;
}

function runBatchTests(plan, worktree, batch, timeoutMs) {
  if (plan.kind === "custom") {
    const result = run("/bin/sh", ["-c", plan.command], { cwd: worktree, timeoutMs });
    return {
      ok: result.ok,
      label: plan.label,
      detail: result.ok ? "" : tail(result.stdout + "\n" + result.stderr, 20),
    };
  }
  if (batch.packages.length === 0) {
    return { ok: true, skipped: "no workspace package matched", label: "skipped: no workspace package" };
  }
  if (plan.kind === "skip") return { ok: true, skipped: plan.reason, label: plan.label };
  const args = batchTestArgs(batch.packages);
  const filters = batch.packages.map((pkg) => "--filter " + pkg.name + "...").join(" ");
  const label = "pnpm " + filters + " test";
  const result = run(plan.command, args, { cwd: worktree, timeoutMs });
  return { ok: result.ok, label, detail: result.ok ? "" : tail(result.stdout + "\n" + result.stderr, 20) };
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

/** One commit at a time: replay, test, eject on failure, continue (the old behavior). */
function runCommitLayer(repo, worktree, pickConfig, parsed, plan, report, testTimeoutMs) {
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
}

/**
 * Module at a time: consecutive commits that map to the same workspace package form
 * one batch. The whole batch is cherry-picked first, then only the packages it touches
 * are tested; a failing batch is rolled back as a unit (the other batches still run)
 * and the last failing commit is recorded.
 */
function runModuleLayer(repo, worktree, pickConfig, parsed, workspace, plan, report, testTimeoutMs) {
  const grouped = groupCommitsByModule(repo, workspace, parsed.commits);
  report.workspace = { file: workspace.file, packages: workspace.packages.length };
  report.skippedCommits = grouped.skipped;
  report.batches = grouped.batches.map((batch) => ({
    ...batch,
    status: "pending",
    reason: null,
    failedCommit: null,
    tests: null,
    detail: null,
  }));

  for (const batch of report.batches) {
    const headBefore = out(["rev-parse", "HEAD"], { cwd: worktree });
    let failure = null;
    let applied = 0;

    for (const entry of batch.commits) {
      const picked = pickCommit(worktree, pickConfig, entry.sha);
      if (picked.ok) {
        applied += 1;
        continue;
      }
      if (picked.empty) {
        entry.empty = true;
        continue;
      }
      resetWorktree(worktree, pickConfig, headBefore);
      const paths = conflictPaths(picked.detail);
      failure = {
        sha: entry.sha,
        reason: picked.timedOut ? "cherry-pick timed out" : "conflict" + (paths.length > 0 ? ": " + paths.join(", ") : ""),
      };
      break;
    }

    if (failure) {
      batch.status = "ejected";
      batch.reason = failure.reason;
      batch.failedCommit = failure.sha;
      continue;
    }
    if (applied === 0) {
      batch.status = "skipped";
      batch.reason = "all commits were empty patches";
      continue;
    }

    const tests = runBatchTests(plan, worktree, batch, testTimeoutMs);
    if (!tests.ok) {
      resetWorktree(worktree, pickConfig, headBefore);
      batch.status = "ejected";
      batch.reason = "tests failed" + (firstLine(tests.detail) ? ": " + firstLine(tests.detail) : "");
      batch.failedCommit = batch.commits[batch.commits.length - 1].sha;
      batch.detail = tests.detail;
      continue;
    }
    batch.status = "merged";
    batch.tests = tests.skipped ? "skipped: " + tests.skipped : tests.label;
  }
}

/**
 * Merge train: replay a commit range onto a target branch inside a temporary
 * worktree. --layer commit is the original per-commit behavior; --layer module (the
 * default when a pnpm workspace is detected) validates one workspace module at a
 * time and ejects a whole failing batch. --layer auto means "module when a workspace
 * exists, otherwise commit"; module without a usable workspace falls back to commit.
 * The temporary worktree is always removed, so a failure never leaves a half-merge
 * state behind.
 */
export function runTrain(
  repo,
  { onto, range, testCommand = null, layer = "module", testTimeoutMs = DEFAULT_TEST_TIMEOUT_MS } = {},
) {
  if (!LAYERS.includes(layer)) throw new Error("--layer must be one of " + LAYERS.join(", "));
  const target = resolveTarget(repo, onto);
  const parsed = parseRange(repo, range);
  const plan = resolveTestPlan(repo, testCommand);
  let workspace = null;
  if (layer !== "commit") {
    try {
      workspace = detectWorkspace(repo);
    } catch {
      workspace = null;
    }
  }
  const effectiveLayer = layer === "commit" || !workspace ? "commit" : "module";
  const notes = [];
  if (plan.kind === "skip") notes.push(plan.reason);
  if (layer !== "commit" && !workspace) {
    notes.push("no usable pnpm workspace found; falling back to --layer commit");
  }
  const report = {
    requestedLayer: layer,
    layer: effectiveLayer,
    onto: target.branch,
    range: String(range),
    tests: plan.label,
    notes,
    entries: [],
    merged: [],
    ejected: [],
    skipped: [],
    batches: [],
    skippedCommits: [],
    workspace: null,
    fastForward: null,
    headBefore: target.commit,
    headAfter: target.commit,
  };

  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "moc-train-"));
  const hooksDir = fs.mkdtempSync(path.join(os.tmpdir(), "moc-train-hooks-"));
  const pickConfig = ["-c", "core.hooksPath=" + hooksDir];

  try {
    const add = git(["worktree", "add", "--detach", worktree, target.commit], { cwd: repo.top, allowFail: true });
    if (add.status !== 0) throw new Error("cannot create the temporary worktree: " + tail(add.stderr, 5));

    if (effectiveLayer === "module") {
      runModuleLayer(repo, worktree, pickConfig, parsed, workspace, plan, report, testTimeoutMs);
      const mergedAny = report.batches.some((batch) => batch.status === "merged");
      report.headAfter = mergedAny ? out(["rev-parse", "HEAD"], { cwd: worktree }) : target.commit;
    } else {
      runCommitLayer(repo, worktree, pickConfig, parsed, plan, report, testTimeoutMs);
      report.headAfter = report.merged.length > 0 ? out(["rev-parse", "HEAD"], { cwd: worktree }) : target.commit;
    }

    report.fastForward = fastForward(repo, target, target.commit, report.headAfter);
    return report;
  } finally {
    run("git", ["worktree", "remove", "--force", worktree], { cwd: repo.top, timeoutMs: 60000 });
    fs.rmSync(worktree, { recursive: true, force: true });
    run("git", ["worktree", "prune"], { cwd: repo.top, timeoutMs: 30000 });
    fs.rmSync(hooksDir, { recursive: true, force: true });
  }
}

function renderCommitReport(report) {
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
  for (const note of report.notes) lines.push("note: " + note);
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

function countBatches(batches, status) {
  return batches.filter((batch) => batch.status === status).length;
}

function renderModuleReport(report) {
  const lines = [];
  lines.push(
    "merge train: " + report.range + " onto " + report.onto + " (layer: module, " + report.batches.length + " batches)",
  );
  lines.push(
    "workspace: " + report.workspace.file + " (" + report.workspace.packages + " packages; layer by module)",
  );
  for (const batch of report.batches) {
    const label = batch.status.padEnd(7);
    const packages = batch.packages.length > 0 ? batch.packages.map((pkg) => pkg.name).join("+") : "(root)";
    const commits = batch.commits.map((entry) => entry.short).join(", ");
    let line = "  " + label + " batch " + batch.index + "  " + packages + "  " + commits;
    if (batch.status === "merged" && batch.tests) line += "  (tests: " + batch.tests + ")";
    else if (batch.status === "ejected") {
      line += "  (last failed commit " + short(batch.failedCommit) + ": " + batch.reason + ")";
    } else if (batch.status === "skipped" && batch.reason) {
      line += "  (" + batch.reason + ")";
    }
    lines.push(line);
  }
  for (const entry of report.skippedCommits) {
    lines.push("  skipped " + entry.short + " " + entry.subject + ": " + entry.reason);
  }
  lines.push("tests: " + report.tests);
  for (const note of report.notes) lines.push("note: " + note);
  if (report.fastForward && report.fastForward.updated) {
    lines.push("fast-forward: " + report.onto + " -> " + short(report.headAfter));
  } else {
    lines.push("fast-forward: nothing to merge");
  }
  lines.push(
    "merged " +
      countBatches(report.batches, "merged") +
      " batches, ejected " +
      countBatches(report.batches, "ejected") +
      " batches, skipped " +
      countBatches(report.batches, "skipped") +
      " batches",
  );
  return lines.join("\n");
}

/** Render the train report as the CLI prints it. */
export function renderTrainReport(report) {
  return report.layer === "module" ? renderModuleReport(report) : renderCommitReport(report);
}
