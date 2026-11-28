#!/usr/bin/env node
// Checks a repo's .logbook/map against its files. No dependencies.
//
//   node map-check.mjs [repo] [--ref <ref>] [--with <path>]... [--json]
//
// Exit codes: 0 clean (info only), 1 errors, 2 drift and no errors,
// 3 the check could not run (not a git repo, unknown ref, bad arguments).
//
// This file only gathers input (the file list and the map files' text) from
// git or the working tree; every rule lives in map-rules.mjs.

import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkMap, checkStitch, mergeFindings, exitCodeFor, selectMapFiles, MAP_ROOT } from "./map-rules.mjs";

const USAGE = `usage: node map-check.mjs [repo] [--ref <ref>] [--with <path>]... [--json]

Checks ${MAP_ROOT}/ in a git repo against the repo's files.

  repo          path inside the repo (default: current directory)
  --ref <ref>   check the map and files at a git ref (branch, tag, sha)
                instead of the working tree; nothing is checked out
  --with <path> also load the map of another repo (a checkout at <path>)
                and check every "at" on edges to the service node naming
                that repo; repeat for more repos. Those maps are read from
                their working trees: --ref applies to this repo only.
  --json        print the full result as JSON

Exit codes: 0 clean, 1 errors, 2 drift only, 3 could not run.`;

class CannotRun extends Error {}

function parseArgs(argv) {
  const opts = { repo: ".", ref: null, with: [], json: false, help: false };
  let repoSeen = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--ref") {
      if (i + 1 >= argv.length) throw new CannotRun("--ref needs a value");
      opts.ref = argv[++i];
    } else if (a.startsWith("--ref=")) opts.ref = a.slice("--ref=".length);
    else if (a === "--with") {
      if (i + 1 >= argv.length) throw new CannotRun("--with needs a path");
      opts.with.push(argv[++i]);
    } else if (a.startsWith("--with=")) opts.with.push(a.slice("--with=".length));
    else if (a.startsWith("-")) throw new CannotRun(`unknown option ${a}`);
    else if (repoSeen) throw new CannotRun(`unexpected argument ${a}`);
    else {
      opts.repo = a;
      repoSeen = true;
    }
  }
  if (opts.ref === "") throw new CannotRun("--ref needs a value");
  if (opts.with.includes("")) throw new CannotRun("--with needs a path");
  return opts;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

const splitZ = (out) => out.split("\0").filter((s) => s.length > 0);

// The tree being checked: a list of files plus a way to read one.
function workingTree(top) {
  // Tracked files plus untracked files git would not ignore: the check runs
  // before a commit, so a new file must count. Files deleted from disk do not.
  const listed = splitZ(git(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]));
  const files = [...new Set(listed)].filter((f) => {
    try {
      lstatSync(join(top, f));
      return true;
    } catch {
      return false;
    }
  });
  return { files, read: (path) => readFileSync(join(top, path), "utf8") };
}

function atRef(top, ref) {
  try {
    git(top, ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`]);
  } catch {
    throw new CannotRun(`unknown ref: ${ref}`);
  }
  const files = splitZ(git(top, ["ls-tree", "-r", "-z", "--name-only", ref]));
  return { files, read: (path) => git(top, ["show", `${ref}:${path}`]) };
}

function toplevel(path) {
  try {
    return git(resolve(path), ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    throw new CannotRun(`not a git repository: ${resolve(path)}`);
  }
}

// Another repo's map for the stitched check, from its working tree.
function loadOther(path) {
  const input = gather(workingTree(toplevel(path)));
  if (input.manifest === null && input.nodes.length === 0) throw new CannotRun(`--with ${path}: no map (${MAP_ROOT}/map.json does not exist there)`);
  return { label: path, manifest: input.manifest, nodes: input.nodes };
}

function gather(tree) {
  const sel = selectMapFiles(tree.files);
  const base = (p) => p.slice(p.lastIndexOf("/") + 1);
  return {
    files: tree.files,
    manifest: sel.manifest === null ? null : tree.read(sel.manifest),
    nodes: sel.nodes.map((p) => ({ name: base(p), text: tree.read(p) })),
    flows: sel.flows.map((p) => ({ name: base(p), text: tree.read(p) })),
  };
}

const LIST_CAP = 30;

function textReport(result, { ref }) {
  const where = ref === null ? "working tree" : `ref ${ref}`;
  const code = exitCodeFor(result);
  if (result.coverage === null) {
    return `map check (${where}): no map — ${MAP_ROOT}/map.json does not exist\nresult: errors (exit ${code})\n`;
  }
  const { claimed, total, percent } = result.coverage;
  const coverage = `coverage ${percent}% (${claimed} of ${total} files)`;
  const lines = [];
  if (code === 0 && result.info.length === 0) {
    return `map check (${where}): clean\n${coverage}\n`;
  }
  lines.push(`map check (${where})`);
  const section = (title, list, fmt) => {
    if (list.length === 0) return;
    lines.push("", `${title} (${list.length})`);
    for (const f of list.slice(0, LIST_CAP)) lines.push(`  ${fmt(f)}`);
    if (list.length > LIST_CAP) lines.push(`  … and ${list.length - LIST_CAP} more (use --json for all)`);
  };
  section("ERRORS", result.errors, (e) => `${e.file ?? "--with"}  ${e.code}  ${e.message}`);
  section("DRIFT", result.drift, (d) => {
    if (d.code === "unclaimed") return `unclaimed  ${d.path}`;
    if (d.code === "dead") return `dead       ${d.file}  "${d.pattern}" matches no file`;
    if (d.code === "unknown-remote-node") return `remote     ${d.file}  ${d.message}`;
    return `step       ${d.file}  ${d.message}`;
  });
  section("INFO", result.info, (i) => `${i.code}  ${i.file ? `${i.file}  ` : ""}${i.message}`);
  lines.push("");
  if (result.areas && result.areas.missing > 0) {
    lines.push(`areas: ${result.areas.missing} of ${result.areas.topLevel} top-level nodes have no area`);
  }
  lines.push(coverage);
  lines.push(`result: ${code === 0 ? "clean" : code === 1 ? "errors" : "drift"} (exit ${code})`);
  return lines.join("\n") + "\n";
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`map-check: ${e.message}\n\n${USAGE}\n`);
    return 3;
  }
  if (opts.help) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  try {
    const top = toplevel(opts.repo);
    const tree = opts.ref === null ? workingTree(top) : atRef(top, opts.ref);
    const input = gather(tree);
    const others = opts.with.map(loadOther);
    let result = checkMap(input);
    if (others.length > 0) result = mergeFindings(result, checkStitch(input, others, top));
    const code = exitCodeFor(result);
    if (opts.json) {
      const out = {
        repo: top,
        ref: opts.ref,
        with: opts.with,
        exitCode: code,
        counts: { errors: result.errors.length, drift: result.drift.length, info: result.info.length },
        ...result,
      };
      process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    } else {
      process.stdout.write(textReport(result, opts));
    }
    return code;
  } catch (e) {
    const msg = e instanceof CannotRun ? e.message : `${e.message ?? e}`;
    process.stderr.write(`map-check: ${msg}\n`);
    return 3;
  }
}

process.exitCode = main(process.argv.slice(2));
