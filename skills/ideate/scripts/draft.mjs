#!/usr/bin/env node
// The ideate draft file: where it lives, saving it safely, listing saved ones.
// No dependencies.
//
//   node draft.mjs path <slug> [--json]          this repo's draft path for <slug>
//   node draft.mjs path --draft <path> [--json]  check a path a viewer handed in;
//                                                its folder's name is the slug
//   node draft.mjs save <path>          read a draft as JSON on stdin, check it,
//                                       write it atomically (refused if invalid);
//                                       <path> must be ~/.logbook/ideate/<repo>/<slug>/draft.json
//   node draft.mjs list [--json]        this repo's saved drafts, newest first
//   node draft.mjs next <path> [--json] where a resumed session goes on: the step,
//                                       and for an audit the stage its run reached
//                                       (next=, then lanes= or batches= still to run,
//                                       and closer_runs= for triage --also)
//
// With LOGBOOK_DRAFT set, `path` behaves as if given `--draft $LOGBOOK_DRAFT`
// (an explicit --draft wins). --json prints { "path", "slug", "given" }.
//
// Exit codes: 0 done, 1 the draft is invalid (nothing written; for next,
// nothing printed but the errors), 3 could not run
// (including a save path outside the drafts root, or not shaped as above).
// Rules (validation, paths, listing order) live in draft-rules.mjs.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { checkDraft, draftPath, draftsRoot, givenDraft, listDrafts, report, resumePoint } from "./draft-rules.mjs";

const USAGE = `usage:
  node draft.mjs path <slug> [--json]
  node draft.mjs path --draft <path> [--json]
  node draft.mjs save <path>      (draft JSON on stdin)
  node draft.mjs list [--json]
  node draft.mjs next <path> [--json]`;

class CannotRun extends Error {}

const home = () => process.env.HOME || homedir();

// This repo's short name: the remote's repo name (stable across worktrees and
// clones with odd directory names), else the top-level directory's name.
function repoName() {
  const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let top;
  try {
    top = git(["rev-parse", "--show-toplevel"]);
  } catch {
    throw new CannotRun("not inside a git repository");
  }
  try {
    const url = git(["remote", "get-url", "origin"]);
    const name = url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop();
    if (name) return name;
  } catch {
    // no origin: fall back to the directory name
  }
  return basename(top);
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function save(given) {
  // Only ever a draft file under the drafts root: never a relative path (which
  // would land in the repo), never `..`, never some other file. Checked before
  // stdin is read, so a refused path writes nothing.
  const { path, slug } = givenDraft(given, home());
  const text = readStdin();
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    process.stderr.write(`draft: stdin is not JSON (${e.message}); nothing written\n`);
    return 1;
  }
  const out = JSON.stringify(value, null, 2) + "\n";
  const result = checkDraft(out, { folder: slug });
  if (result.errors.length > 0) {
    process.stderr.write(report(result));
    process.stderr.write("draft: not saved\n");
    return 1;
  }
  if (result.warnings.length > 0) process.stderr.write(report(result));
  // Atomic: write a temp file beside the target, then rename over it, so a
  // reader watching the file never sees half a draft.
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, out);
    renameSync(tmp, path);
  } catch (e) {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    throw new CannotRun(`cannot write ${path}: ${e.code ?? e.message}`);
  }
  process.stdout.write(`${path}\n`);
  return 0;
}

function list(json) {
  const root = join(draftsRoot(home()), repoName());
  let slugs = [];
  try {
    slugs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    slugs = [];
  }
  const entries = slugs
    .filter((slug) => existsSync(join(root, slug, "draft.json")))
    .map((slug) => ({ slug, text: readFileSync(join(root, slug, "draft.json"), "utf8") }));
  const rows = listDrafts(entries);
  if (json) {
    process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
  } else if (rows.length === 0) {
    process.stdout.write(`No saved drafts for this repo (${root}).\n`);
  } else {
    const w = Math.max(...rows.map((r) => r.slug.length));
    for (const r of rows) process.stdout.write(`${r.slug.padEnd(w)}  ${r.status.padEnd(13)}  ${r.updated_at.slice(0, 16).replace("T", " ")}  ${r.title || "(no title yet)"}\n`);
  }
  return 0;
}

function path(args) {
  let flag = null;
  let slug = null;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") json = true;
    else if (a === "--draft") {
      if (i + 1 >= args.length) throw new CannotRun(`--draft needs a path\n${USAGE}`);
      flag = args[++i];
    } else if (a.startsWith("--draft=")) flag = a.slice("--draft=".length);
    else if (slug === null && !a.startsWith("--")) slug = a;
    else throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
  }
  const handed = (flag !== null && flag !== "") || Boolean(process.env.LOGBOOK_DRAFT);
  if (!handed && slug === null) throw new CannotRun(`path needs a slug, or --draft <path>\n${USAGE}`);
  const r = draftPath({ env: process.env, home: home(), repoName: handed ? "-" : repoName(), slug, flag });
  process.stdout.write(json ? JSON.stringify(r, null, 2) + "\n" : `${r.path}\n`);
  return 0;
}

function next(args) {
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  if (rest.length !== 1) throw new CannotRun(`next needs one draft path\n${USAGE}`);
  const { path, slug } = givenDraft(rest[0], home());
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new CannotRun(`cannot read ${path}: ${e.code ?? e.message}`);
  }
  const result = checkDraft(text, { folder: slug });
  if (result.errors.length > 0) {
    process.stderr.write(report(result));
    return 1;
  }
  const r = resumePoint(JSON.parse(text));
  if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  else {
    const lines = [`next=${r.next}`, `status=${r.status}`, `mode=${r.mode ?? ""}`];
    if (r.run) lines.push(`run=${r.run}`);
    if (r.lanes) lines.push(`lanes=${r.lanes.join(",")}`);
    if (r.batches) lines.push(`batches=${r.batches.join(",")}`);
    if (r.closer_runs?.length) lines.push(`closer_runs=${r.closer_runs.join(",")}`);
    process.stdout.write(lines.join("\n") + "\n");
  }
  return 0;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "path") return path(rest);
    if (cmd === "save" && rest.length === 1) return save(rest[0]);
    if (cmd === "list" && rest.every((a) => a === "--json")) return list(rest.includes("--json"));
    if (cmd === "next") return next(rest);
    throw new CannotRun(`unknown command\n${USAGE}`);
  } catch (e) {
    process.stderr.write(`draft: ${e.message}\n`);
    return 3;
  }
}

process.exitCode = main(process.argv.slice(2));
