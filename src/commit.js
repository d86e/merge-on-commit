import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, hasHead, out } from "./git.js";
import { headMode, recordBases } from "./base.js";
import { ensureStateDir } from "./repo.js";

function tempIndex(repo) {
  const stateDir = ensureStateDir(repo);
  return path.join(stateDir, "index-commit-" + process.pid + "-" + crypto.randomBytes(4).toString("hex"));
}

function writeTreeFrom(repo, headTree, entries) {
  const indexFile = tempIndex(repo);
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    if (headTree) git(["read-tree", headTree], { cwd: repo.top, env });
    else git(["read-tree", "--empty"], { cwd: repo.top, env });
    for (const entry of entries) {
      const blob = out(["hash-object", "-w", "--stdin"], { cwd: repo.top, input: entry.content });
      const mode = entry.mode || "100644";
      git(["update-index", "--add", "--cacheinfo", mode + "," + blob + "," + entry.path], { cwd: repo.top, env });
      entry.blob = blob;
    }
    return out(["write-tree"], { cwd: repo.top, env });
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

function mergeTrees(repo, baseTree, oursTree, theirsTree) {
  const result = git(["merge-tree", "--write-tree", "--merge-base=" + baseTree, oursTree, theirsTree], {
    cwd: repo.top,
    allowFail: true,
  });
  const firstLine = (result.stdout || "").split("\n")[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(firstLine)) {
    throw new Error("merge-tree produced no tree: " + (result.stderr || result.stdout).trim());
  }
  return { tree: firstLine, conflicted: result.status !== 0 };
}

/**
 * Commit the given file contents without touching the working tree or the index,
 * and without running hooks. When HEAD moves underneath us, rebuild from the new
 * HEAD and merge instead of overwriting it.
 */
export function commitPaths(repo, { message, entries, bases = {}, dryRun = false }) {
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: repo.top, allowFail: true }).stdout.trim();
  if (!branch) throw new Error("not on a branch (detached HEAD)");

  const startHead = hasHead(repo.top) ? out(["rev-parse", "HEAD"], { cwd: repo.top }) : null;
  const startTree = startHead ? out(["rev-parse", "HEAD^{tree}"], { cwd: repo.top }) : null;

  const msgs = path.join(os.tmpdir(), "moc-msg-" + process.pid);
  fs.writeFileSync(msgs, message.endsWith("\n") ? message : message + "\n");

  const messageFile = msgs;
  const authored = [];

  try {
    let head = startHead;
    for (let attempt = 0; attempt < 5; attempt++) {
      const headTree = head ? out(["rev-parse", head + "^{tree}"], { cwd: repo.top }) : null;
      for (const entry of entries) {
        entry.mode = head ? headMode(repo, entry.path) : entry.mode || "100644";
      }
      const ourTree = writeTreeFrom(repo, headTree, entries);

      let tree = ourTree;
      let conflicted = false;
      if (startTree && head && head !== startHead) {
        const merged = mergeTrees(repo, startTree, headTree, ourTree);
        tree = merged.tree;
        conflicted = merged.conflicted;
      }

      const args = ["commit-tree", tree];
      if (head) args.push("-p", head);
      args.push("-F", messageFile);
      const commit = out(args, { cwd: repo.top });

      if (dryRun) return { commit, tree, conflicted, dryRun: true };

      const ref = "refs/heads/" + branch;
      const update = git(["update-ref", ref, commit, head || "0".repeat(commit.length)], {
        cwd: repo.top,
        allowFail: true,
      });
      if (update.status === 0) {
        recordBases(repo, entries.map((entry) => ({ path: entry.path, blob: entry.blob })));
        return { commit, tree, conflicted, branch, previous: head };
      }
      head = hasHead(repo.top) ? out(["rev-parse", "HEAD"], { cwd: repo.top }) : null;
    }
    throw new Error("could not update the branch after 5 attempts (too much concurrent activity)");
  } finally {
    fs.rmSync(messageFile, { force: true });
  }
}
