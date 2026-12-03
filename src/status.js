import { git, out } from "./git.js";
import { repoInfo } from "./repo.js";

/** Every commit that recorded an unresolved conflict, newest first. */
export function listConflicts(repo = repoInfo(process.cwd())) {
  const hashes = git(["log", "--format=%H", "--grep=^Merge-Conflict:"], { cwd: repo.top, allowFail: true })
    .stdout.trim().split("\n").filter(Boolean);

  const conflicts = [];
  for (const hash of hashes) {
    const body = out(["show", "-s", "--format=%B", hash], { cwd: repo.top });
    const id = (body.match(/^Merge-Conflict:\s*(\S+)/m) || [])[1];
    const paths = (body.match(/^Conflicted-Paths:\s*(.+)$/m) || [])[1];
    const resolved = git(["log", "--format=%H", "--grep=^Resolve: " + id], { cwd: repo.top, allowFail: true })
      .stdout.trim().length > 0;
    conflicts.push({
      id,
      commit: hash,
      subject: out(["show", "-s", "--format=%s", hash], { cwd: repo.top }),
      paths: paths ? paths.split(/,\s*/) : [],
      resolved,
    });
  }
  return conflicts;
}

/** Render the conflict list as text. */
export function renderConflicts(conflicts) {
  if (conflicts.length === 0) return "No conflicts recorded.";
  const lines = [];
  for (const conflict of conflicts) {
    lines.push((conflict.resolved ? "[resolved] " : "[open]     ") + conflict.id + "  " + conflict.commit.slice(0, 8) + "  " + conflict.subject);
    if (conflict.paths.length) lines.push("           paths: " + conflict.paths.join(", "));
  }
  return lines.join("\n");
}
