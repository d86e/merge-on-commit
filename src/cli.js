import fs from "node:fs";
import path from "node:path";
import { git, out } from "./git.js";
import { readJson, relativeToRepo, repoInfo } from "./repo.js";
import { commitPaths } from "./commit.js";
import { LAYERS, renderTrainReport, runTrain } from "./train.js";
import { preCommit, prepareCommitMsg } from "./hooks.js";
import { MARKER, VERSION as TOOL_VERSION, init, legacyFields } from "./init.js";
import { listConflicts, renderConflicts } from "./status.js";

const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const USAGE = [
  "merge-on-commit " + VERSION,
  "",
  "USAGE",
  "  moc init [--hooks-path <dir>] [--pin] [--force]  install the hooks",
  "  moc init --pin                    keep the hooks dir in config.json (local machine only)",
  "  moc commit -m <msg> [targets...]             commit without touching the index or working tree",
  "  moc status [--json]                          list recorded conflicts",
  "  moc train --onto <ref> --range <a..b> [--test <cmd>] [--layer auto|module|commit]",
  "                                            replay a commit range onto <ref>, test each commit,",
  "                                            fast-forward the commits that pass (alias: merge-train);",
  "                                            module layer groups commits by pnpm workspace package",
  "  moc doctor                                   check the environment",
  "  moc hook <name> [args...]                    internal: called by git",
  "",
  "COMMIT TARGETS",
  "  <path>                 commit the working-tree content of <path>",
  "  --set <path>=<file>    commit <file> content as <path> (repeatable)",
  "  --base <path>=<sha>    override the merge base blob for <path> (repeatable)",
  "  --dry-run              build the commit but do not move the branch",
  "",
  "ENVIRONMENT",
  "  MOC_DISABLE=1          skip both hooks for one command",
].join("\n");

function fail(message, code = 1) {
  process.stderr.write("moc: " + message + "\n");
  process.exit(code);
}

function takeValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined) fail(flag + " needs a value", 2);
  return value;
}

function parsePairs(values) {
  const map = {};
  for (const value of values) {
    const at = value.indexOf("=");
    if (at <= 0) fail("expected <path>=<value>, got: " + value, 2);
    map[value.slice(0, at)] = value.slice(at + 1);
  }
  return map;
}
function commandInit(argv) {
  let hooksPath;
  let force = false;
  let pin = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--hooks-path") hooksPath = takeValue(argv, i++, "--hooks-path");
    else if (argv[i] === "--force") force = true;
    else if (argv[i] === "--pin") pin = true;
    else fail("unknown option: " + argv[i], 2);
  }
  const repo = repoInfo(process.cwd());
  const result = init(repo, { hooksPath, force, pin });
  for (const entry of result.results) {
    const label = path.relative(repo.top, entry.installed);
    const note = entry.previous ? " (previous hook kept as " + entry.previous + ")" : "";
    process.stdout.write("installed " + label + note + "\n");
  }
  process.stdout.write("hooks dir: " + result.hooksDir + "\n");
  if (result.legacy.length > 0) {
    process.stdout.write("migrated config: dropped machine paths (" + result.legacy.join(", ") + ")\n");
  }
  if (result.config.pin) process.stdout.write("pinned hooks dir in config.json: " + result.config.pin + "\n");
}

function commandCommit(argv) {
  let message;
  let messageFile;
  let dryRun = false;
  const sets = [];
  const bases = [];
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-m" || arg === "--message") message = takeValue(argv, i++, arg);
    else if (arg === "-F" || arg === "--file") messageFile = takeValue(argv, i++, arg);
    else if (arg === "--set") sets.push(takeValue(argv, i++, "--set"));
    else if (arg === "--base") bases.push(takeValue(argv, i++, "--base"));
    else if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("-")) fail("unknown option: " + arg, 2);
    else paths.push(arg);
  }

  if (message === undefined && messageFile === undefined) fail("a message is required (-m or -F)", 2);
  if (message === undefined) message = fs.readFileSync(messageFile, "utf8");

  const repo = repoInfo(process.cwd());
  const setMap = parsePairs(sets);
  const baseMap = parsePairs(bases);
  const entries = [];

  for (const file of paths) {
    const rel = relativeToRepo(repo, file);
    const abs = path.join(repo.top, rel);
    if (!fs.existsSync(abs)) fail("no such file: " + file, 2);
    entries.push({ path: rel, content: fs.readFileSync(abs) });
  }
  for (const rel of Object.keys(setMap)) {
    const abs = path.resolve(repo.cwd, setMap[rel]);
    if (!fs.existsSync(abs)) fail("no such file: " + setMap[rel], 2);
    entries.push({ path: rel, content: fs.readFileSync(abs) });
  }
  if (entries.length === 0) fail("nothing to commit: pass a path or --set", 2);

  const result = commitPaths(repo, { message, entries, bases: baseMap, dryRun });
  if (result.dryRun) {
    const suffix = result.conflicted ? " (conflict)" : "";
    process.stdout.write("would commit " + result.tree.slice(0, 8) + suffix + "\n");
    return;
  }
  const marker = result.conflicted ? "(conflict) " : "";
  process.stdout.write(result.commit.slice(0, 8) + " " + marker + "on " + result.branch + "\n");
}

function commandTrain(argv) {
  let onto;
  let range;
  let testCommand;
  let layer = "module";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--onto") onto = takeValue(argv, i++, arg);
    else if (arg === "--range") range = takeValue(argv, i++, arg);
    else if (arg === "--test") testCommand = takeValue(argv, i++, arg);
    else if (arg === "--layer") layer = takeValue(argv, i++, arg);
    else if (arg.startsWith("-")) fail("unknown option: " + arg, 2);
    else fail("unexpected argument: " + arg, 2);
  }
  if (!onto) fail("train needs --onto <ref>", 2);
  if (!range) fail("train needs --range <a..b>", 2);
  if (!LAYERS.includes(layer)) fail("--layer must be one of " + LAYERS.join(", "), 2);
  const repo = repoInfo(process.cwd());
  const report = runTrain(repo, { onto, range, testCommand, layer });
  process.stdout.write(renderTrainReport(report) + "\n");
  if (report.layer === "module") {
    for (const batch of report.batches) {
      if (batch.status === "ejected" && batch.detail) {
        process.stderr.write("--- batch " + batch.index + " test output ---\n" + batch.detail + "\n");
      }
    }
    process.exit(report.batches.some((batch) => batch.status === "ejected") ? 1 : 0);
  }
  for (const entry of report.ejected) {
    if (entry.detail) process.stderr.write("--- " + entry.short + " test output ---\n" + entry.detail + "\n");
  }
  process.exit(report.ejected.length > 0 ? 1 : 0);
}

function commandStatus(argv) {
  const json = argv.includes("--json");
  const conflicts = listConflicts();
  if (json) process.stdout.write(JSON.stringify(conflicts, null, 2) + "\n");
  else process.stdout.write(renderConflicts(conflicts) + "\n");
}
function versionParts(text) {
  const match = text.match(/(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2])] : [0, 0];
}

function commandDoctor() {
  const repo = repoInfo(process.cwd());
  const gitVersion = out(["--version"]);
  const pair = versionParts(gitVersion);
  const modern = pair[0] > 2 || (pair[0] === 2 && pair[1] >= 40);
  const config = readJson(path.join(repo.stateDir, "config.json"), null);
  const legacy = legacyFields(config);
  const pinned = config && typeof config.pin === "string" && path.isAbsolute(config.pin) ? config.pin : null;
  const hooksPath = git(["config", "--get", "core.hooksPath"], { cwd: repo.top, allowFail: true }).stdout.trim();
  // The hooks directory is re-derived, not read from config.json: a pinned path
  // is the only record, core.hooksPath / git's default otherwise.
  const target = pinned || (hooksPath ? path.resolve(repo.top, hooksPath) : repo.hooksDir);
  const installed = ["pre-commit", "prepare-commit-msg"].every((hook) => {
    const file = path.join(target, hook);
    return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(MARKER);
  });
  let configRow;
  if (legacy.length > 0) {
    configRow = ["config", "legacy machine paths (" + legacy.join(", ") + "); fix: moc init", false];
  } else if (pinned) {
    configRow = ["config pin", pinned + " (this machine only)", fs.existsSync(pinned)];
  } else {
    configRow = ["config", "portable, merge-on-commit " + TOOL_VERSION, true];
  }
  const rows = [
    ["node", process.version, true],
    ["git", gitVersion, modern],
    ["hooks installed", String(installed), installed],
    ["core.hooksPath", hooksPath || "(unset)", !hooksPath || path.resolve(repo.top, hooksPath) === target],
    configRow,
  ];
  let failed = false;
  for (const row of rows) {
    if (!row[2]) failed = true;
    process.stdout.write((row[2] ? "ok   " : "FAIL ") + row[0] + ": " + row[1] + "\n");
  }
  process.exit(failed ? 1 : 0);
}

function commandHook(argv) {
  const name = argv[0];
  if (name === "pre-commit") process.exit(preCommit());
  if (name === "prepare-commit-msg") process.exit(prepareCommitMsg(argv[1], argv[2]));
  fail("unknown hook: " + name, 2);
}

function main(argv) {
  const command = argv[0];
  const rest = argv.slice(1);
  if (command === undefined || command === "-h" || command === "--help" || command === "help") {
    process.stdout.write(USAGE + "\n");
    return;
  }
  if (command === "-V" || command === "--version" || command === "version") {
    process.stdout.write(VERSION + "\n");
    return;
  }
  if (command === "init") return commandInit(rest);
  if (command === "commit") return commandCommit(rest);
  if (command === "train" || command === "merge-train") return commandTrain(rest);
  if (command === "status") return commandStatus(rest);
  if (command === "doctor") return commandDoctor(rest);
  if (command === "hook") return commandHook(rest);
  fail("unknown command: " + command, 2);
}

/** CLI entry point. */
export function run(argv) {
  try {
    main(argv);
  } catch (error) {
    fail(error && error.message ? error.message : String(error));
  }
}