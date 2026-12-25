#!/usr/bin/env node
// `/logbook:harness export`: writes a snapshot of a board's harness into the
// repo, on a new branch in a new worktree, as one commit. No dependencies.
//
//   node harness-export.mjs [repo] [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] [--dry-run] [--json]
//
// It reads the harness the way a session loads it (harness-io.mjs): the core
// and the four default stage files, over GET, with the person's own key. The
// key and the server come only from LOGBOOK_API_KEY or the `logbook` MCP
// server in their own Claude Code config; the board from LOGBOOK_BOARD, then
// .logbook/logbook.json (its board only), then the MCP URL. It never writes to
// the board: every request is a GET.
//
// Then, unless --dry-run, it cuts `harness/export-<date>` (`-2`, `-3`, … when
// taken) from origin/<base> with --no-track into a sibling worktree, writes
// only its own files (CLAUDE.md, AGENTS.md, .logbook/harness/**,
// .claude/skills/<name>/SKILL.md), removes the ones an earlier export wrote
// that this one doesn't, replaces a .claude/CLAUDE.md the team wrote with a
// pointer (retired with CLAUDE.md), and commits only those paths. It never touches the
// person's checkout, never pushes, never uses `git add -f`, and never
// reuses, resets or removes a branch or worktree it didn't just make.
//
// Exit codes: 0 done (a board with no harness included: nothing is written),
// 3 could not run (the message says why).
//
// Every rule is in harness-export-rules.mjs.

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_STAGE_KEYS, failureReason, harnessUrl, resolveBoard, resolveServer } from "./harness-rules.mjs";
import { AGENT_FILES, HARNESS_DIR, RETIRED_FILES, SKILLS_DIR, isSnapshot, leaks, planExport } from "./harness-export-rules.mjs";
import { fetchFile, readBoard, readMcpConfig, sessionServer } from "./harness-io.mjs";

const USAGE = `usage:
  node harness-export.mjs [repo] [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] [--dry-run] [--json]

  repo            a path inside the repo (default: current directory)
  --base <branch> the branch to cut from (default: origin's default branch)
  --date <day>    the snapshot's date and the branch's (default: today, UTC)
  --message <m>   the commit message (default: "harness: export the <board> board's harness")
  --dry-run       read the harness and print what would be written; write nothing
  --json          print the full result as JSON

The board: LOGBOOK_BOARD, else .logbook/logbook.json, else the logbook MCP URL's.
The key: LOGBOOK_API_KEY, else the logbook MCP server in your own Claude Code config.

Exit codes: 0 done, 3 could not run.`;

/** How long one read may take. An export is run by hand, so it can wait longer than a session start. */
const READ_TIMEOUT_MS = 15_000;

export class CannotRun extends Error {}

function parseArgs(argv) {
  const opts = { repo: ".", base: null, date: null, message: null, dryRun: false, json: false, help: false };
  const single = { "--base": "base", "--date": "date", "--message": "message" };
  let repoSeen = false;
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let val = null;
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq > 0) {
      val = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    if (a === "--json") opts.json = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (single[a]) {
      const v = val !== null ? val : argv[++i];
      if (!v) throw new CannotRun(`${a} needs a value`);
      opts[single[a]] = v;
    } else if (a.startsWith("-")) throw new CannotRun(`unknown option ${a}`);
    else if (repoSeen) throw new CannotRun(`unexpected argument ${a}`);
    else {
      opts.repo = a;
      repoSeen = true;
    }
  }
  if (opts.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) throw new CannotRun("--date is YYYY-MM-DD");
  return opts;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args).trim();
  } catch {
    return null;
  }
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Reading the board: GETs only

/**
 * The board client: reads, and nothing else. `read(target)` GETs one served
 * file ({ kind: "core" } or { kind: "stage", key }) and returns fetchFile's
 * answer. There is no write method to call.
 */
export function httpClient({ origin, key, board }) {
  return {
    read: (target) => fetchFile(harnessUrl(origin, board, target), key, null, { timeoutMs: READ_TIMEOUT_MS }),
  };
}

/** Where to read from, the way the loader finds it. Throws CannotRun when it can't. */
export async function resolveWhere(top) {
  const mcp = readMcpConfig(top);
  let server = resolveServer({ envKey: process.env.LOGBOOK_API_KEY || "", mcp });
  if (server.skip) server = sessionServer(mcp) || server;
  if (server.skip === "no-key")
    throw new CannotRun("no Logbook key: set LOGBOOK_API_KEY, or add the logbook MCP server with its key to your own Claude Code config");
  if (server.skip) throw new CannotRun("the logbook MCP server in your Claude Code config has no usable URL");
  const found = resolveBoard({ bs: await readBoard(top, server.origin), boardUrl: server.boardUrl });
  if (found.mismatch)
    throw new CannotRun(`.logbook/logbook.json names another server than your key's, so its board is not used: pass the board with LOGBOOK_BOARD=<slug>`);
  if (!found.board) throw new CannotRun("no board: pass it with LOGBOOK_BOARD=<slug> (or name it in .logbook/logbook.json)");
  return { origin: server.origin, key: server.key, board: found.board };
}

/** The core and every default stage's file, fresh. Any failure stops the export: a snapshot is never built from a cache. */
export async function readHarness(client) {
  const answers = {};
  for (const target of [{ kind: "core" }, ...DEFAULT_STAGE_KEYS.map((key) => ({ kind: "stage", key }))]) {
    const what = target.kind === "core" ? "the core" : `the ${target.key} stage`;
    const r = await client.read(target);
    if (!r || r.failure || r.status !== 200 || typeof r.body !== "string") {
      const failure = r && r.failure ? r.failure : { status: r && r.status };
      throw new CannotRun(`${failureReason(failure)} for ${what}, so nothing was exported`);
    }
    answers[target.kind === "core" ? "core" : target.key] = { markdown: r.body, headers: r.headers || {} };
  }
  const { core, ...stages } = answers;
  return { core, stages };
}

// ---------------------------------------------------------------------------
// Writing: a new branch in a new worktree, one commit

function defaultBase(top) {
  const head = tryGit(top, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head.replace(/^origin\//, "");
  const ls = tryGit(top, ["ls-remote", "--symref", "origin", "HEAD"]);
  const m = ls && ls.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
  return m ? m[1] : "main";
}

/** The first free `harness/export-<date>[-n]` branch and its sibling folder. */
function freeBranch(top, date) {
  for (let n = 1; n < 100; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const branch = `harness/export-${date}${suffix}`;
    const folder = join(dirname(top), `${basename(top)}-harness-export-${date}${suffix}`);
    const local = tryGit(top, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    const remote = tryGit(top, ["ls-remote", "--heads", "origin", branch]);
    if (!local && !remote && !existsSync(folder)) return { branch, folder };
  }
  throw new CannotRun("no free harness/export branch name for that date");
}

/** Is `rel` (or any folder on its way) a link? Returns the first one, or null. */
function linkOnPath(root, rel) {
  const parts = rel.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const p = join(root, ...parts.slice(0, i));
    try {
      if (lstatSync(p).isSymbolicLink()) return parts.slice(0, i).join("/");
    } catch {
      return null; // not there yet: nothing further down exists either
    }
  }
  return null;
}

/**
 * Which files to write. A target that is a link is never written through: a
 * CLAUDE.md that links to AGENTS.md (which is written) stays the link; any
 * other link, or a folder on the way that is one, stops the export.
 */
function writable(folder, files, retired = []) {
  const real = realpathSync(folder);
  // A retired file's pointer is never a link's target: a link to it would make the pointer the file a session loads.
  const paths = new Set(files.map((f) => f.path).filter((p) => !retired.includes(p)));
  const write = [];
  const links = [];
  for (const f of files) {
    const link = linkOnPath(folder, f.path);
    if (!link) {
      // The plan names skills around the team's own; this only catches a base that moved since.
      if (f.path.startsWith(`${SKILLS_DIR}/`) && existsSync(join(folder, f.path)) && !isSnapshot(readFileSync(join(folder, f.path), "utf8")))
        throw new CannotRun(`${f.path} is the team's own skill on the base branch: the export won't overwrite it. Run the export again.`);
      write.push(f);
      continue;
    }
    let to = null;
    try {
      to = realpathSync(join(folder, f.path));
    } catch {}
    const target = to && to.startsWith(real + sep) ? to.slice(real.length + 1).split(sep).join("/") : null;
    if (link === f.path && target && target !== f.path && paths.has(target) && !linkOnPath(folder, target)) {
      links.push({ path: f.path, to: target });
      continue;
    }
    throw new CannotRun(`${link} is a link on the base branch: the export won't write through it`);
  }
  return { write, links };
}

/**
 * What an earlier export wrote that this one doesn't: every file under
 * .logbook/harness/, and each .claude/skills/<name>/SKILL.md that opens with
 * the snapshot notice. A skill the team wrote by hand is never touched.
 */
function staleFiles(folder, keep) {
  const tracked = (spec) => (tryGit(folder, ["ls-files", "-z", "--", spec]) || "").split("\0").filter(Boolean);
  const out = [];
  for (const p of tracked(HARNESS_DIR)) if (!keep.has(p)) out.push(p);
  for (const p of tracked(SKILLS_DIR)) {
    if (keep.has(p) || !/^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(p)) continue;
    let text = null;
    try {
      text = readFileSync(join(folder, p), "utf8");
    } catch {}
    if (isSnapshot(text)) out.push(p);
  }
  return out;
}

/**
 * The skill folders under .claude/skills/ on `ref` that the team wrote by
 * hand: every name there except a folder whose SKILL.md opens with the
 * snapshot notice (an earlier export's, which this one may rewrite).
 */
function handWrittenSkills(top, ref) {
  const listed = (tryGit(top, ["ls-tree", "-r", "-z", "--name-only", ref, "--", `${SKILLS_DIR}/`]) || "").split("\0").filter(Boolean);
  const names = new Set(listed.map((p) => p.slice(SKILLS_DIR.length + 1).split("/")[0]).filter(Boolean));
  const taken = [];
  for (const name of names) {
    const skill = `${SKILLS_DIR}/${name}/SKILL.md`;
    const text = listed.includes(skill) ? tryGit(top, ["show", `${ref}:${skill}`]) : null;
    if (!isSnapshot(text)) taken.push(name);
  }
  return taken.sort();
}

/**
 * Stop before planning when CLAUDE.md or AGENTS.md on `ref` is a link to a
 * file the export would retire (.claude/CLAUDE.md): the export won't write
 * through it, the same refusal writable() gives any link whose target it
 * doesn't write. Checked for a dry run too, so no plan describes CLAUDE.md
 * as the always-on core when it would not hold it.
 */
function refuseLinksToRetired(top, ref) {
  for (const p of AGENT_FILES) {
    const entry = tryGit(top, ["ls-tree", ref, "--", p]);
    if (!entry || !entry.startsWith("120000 ")) continue;
    const to = tryGit(top, ["cat-file", "-p", `${ref}:${p}`]);
    if (to === null || to.startsWith("/")) continue; // writable() refuses those
    if (RETIRED_FILES.includes(posix.normalize(posix.join(posix.dirname(p), to)))) throw new CannotRun(`${p} is a link on the base branch: the export won't write through it`);
  }
}

/**
 * The files to retire (RETIRED_FILES) that `ref` holds as the team's own: a
 * regular file without the snapshot notice. A link is never written through,
 * and a pointer an earlier export wrote is left as it is.
 */
function retiredFiles(top, ref) {
  return RETIRED_FILES.filter((p) => {
    const entry = tryGit(top, ["ls-tree", ref, "--", p]);
    if (!entry || !/^100(644|755) blob /.test(entry)) return false;
    return !isSnapshot(tryGit(top, ["show", `${ref}:${p}`]));
  });
}

/**
 * Does the exported tree hold a .claude/CLAUDE.md that this export left as it
 * was, so that sessions go on loading it beside the harness? A link (never
 * written through), or a file by that name in another case on a disk that
 * ignores it. An earlier export's pointer holds no rules, so it isn't one.
 */
function staysLoaded(folder, path) {
  const at = join(folder, path);
  if (!existsSync(at)) return false;
  return !(lstatSync(at).isFile() && isSnapshot(readFileSync(at, "utf8")));
}

function cleanup(top, folder, branch) {
  tryGit(top, ["worktree", "remove", "--force", folder]);
  tryGit(top, ["branch", "-D", branch]);
}

/**
 * The export, with the board client given: read, plan, and (unless dryRun)
 * branch, write and commit. Returns { result, report }.
 */
export async function exportHarness({ repo = ".", client, board, secrets = {}, base = null, date = null, message = null, dryRun = false }) {
  const top = tryGit(resolve(repo), ["rev-parse", "--show-toplevel"]);
  if (!top) throw new CannotRun(`${repo} is not in a git repo`);
  const day = date ?? today();

  const harness = await readHarness(client);
  const first = planExport({ board, date: day, ...harness });
  if (first.empty) return { result: { changed: false, empty: true, board, files: [], retired: [] }, report: first.report };

  // The tree the export is cut from: origin/<base>, fetched (a dry run doesn't
  // fetch; it uses what is here). Its hand-written skill folders are never
  // written into, so the plan names skills around them.
  const hasOrigin = Boolean(tryGit(top, ["remote", "get-url", "origin"]));
  if (!dryRun && !hasOrigin) throw new CannotRun("the repo has no origin remote to cut the export from");
  const from = base ?? (hasOrigin ? defaultBase(top) : null);
  if (!dryRun) {
    try {
      git(top, ["fetch", "--quiet", "origin", from]);
    } catch (e) {
      throw new CannotRun(`cannot fetch origin ${from}: ${String(e.stderr || e.message).trim()}`);
    }
  }
  const ref = from && tryGit(top, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${from}`]) ? `origin/${from}` : "HEAD";
  refuseLinksToRetired(top, ref);
  const plan = planExport({ board, date: day, ...harness, takenSkills: handWrittenSkills(top, ref), retire: retiredFiles(top, ref) });
  const summary = { board, name: plan.name, stages: plan.stages, docs: plan.docs, skills: plan.skills, flags: plan.flags, retired: plan.retired };

  // The key and the server's URL never reach a file.
  const leaked = leaks(plan.files, secrets);
  if (leaked.length)
    throw new CannotRun(
      `${leaked.map((l) => `${l.path} would hold ${l.what}`).join("; ")}: nothing was written. Take it out of that harness entry, then export again.`,
    );

  if (dryRun) {
    return {
      result: { changed: false, dry_run: true, ...summary, files: plan.files.map((f) => ({ path: f.path, what: f.what, chars: f.text.length })) },
      report: plan.report,
    };
  }

  const { branch, folder } = freeBranch(top, day);
  git(top, ["worktree", "add", "--quiet", "--no-track", "-b", branch, folder, `origin/${from}`]);
  try {
    // A path git ignores would need `git add -f`: stop instead.
    const ignored = tryGit(folder, ["check-ignore", "--", ...plan.files.map((f) => f.path)]);
    if (ignored)
      throw new CannotRun(`git ignores ${ignored.split("\n").join(", ")} on ${from}: the export won't force it in (no git add -f). Stop ignoring it first.`);
    const { write, links } = writable(folder, plan.files, plan.retired);
    const keep = new Set(plan.files.map((f) => f.path));
    const removed = staleFiles(folder, keep);

    for (const f of write) {
      mkdirSync(dirname(join(folder, f.path)), { recursive: true });
      writeFileSync(join(folder, f.path), f.text);
    }
    if (removed.length) git(folder, ["rm", "--quiet", "--", ...removed]);
    // .claude/CLAUDE.md, retired with CLAUDE.md, is one of the files written: a pointer.
    const retired = plan.retired.filter((p) => write.some((f) => f.path === p));
    const paths = [...write.map((f) => f.path), ...removed];
    git(folder, ["add", "--", ...write.map((f) => f.path)]);
    if (!tryGit(folder, ["status", "--porcelain", "--", ...paths])) {
      cleanup(top, folder, branch);
      return {
        result: { changed: false, up_to_date: true, ...summary, retired, base: from },
        report: `The repo already holds this snapshot of the \`${board}\` board's harness on ${from}: nothing to commit, no branch made.`,
      };
    }
    const msg = message ?? `harness: export the ${board} board's harness (snapshot ${day})`;
    git(folder, ["commit", "--quiet", "-m", msg, "--", ...paths]);
    const commit = git(folder, ["rev-parse", "HEAD"]).trim();
    const result = {
      changed: true,
      ...summary,
      branch,
      worktree: folder,
      base: from,
      commit,
      files: write.map((f) => ({ path: f.path, what: f.what, chars: f.text.length })),
      links,
      removed,
      retired,
      claude_dir_md: RETIRED_FILES.some((p) => staysLoaded(folder, p)),
    };
    const report = [
      plan.report,
      "",
      `Committed on \`${branch}\` in ${folder} (from origin/${from}), one commit.`,
      ...(links.length ? links.map((l) => `- \`${l.path}\` stays a link to \`${l.to}\`.`) : []),
      ...(removed.length ? [`Removed, written by an earlier export and not this one: ${removed.map((p) => `\`${p}\``).join(", ")}.`] : []),
      ...(result.claude_dir_md ? ["`.claude/CLAUDE.md` is not touched, and still loads in sessions."] : []),
      "",
      `Nothing is pushed. Push with \`git -C ${folder} push -u origin refs/heads/${branch}:refs/heads/${branch}\`.`,
    ].join("\n");
    return { result, report };
  } catch (e) {
    cleanup(top, folder, branch);
    throw e;
  }
}

export async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.help) {
      process.stdout.write(USAGE + "\n");
      return 0;
    }
    const top = tryGit(resolve(opts.repo), ["rev-parse", "--show-toplevel"]);
    if (!top) throw new CannotRun(`${opts.repo} is not in a git repo`);
    const where = await resolveWhere(top);
    const { result, report } = await exportHarness({
      repo: top,
      client: httpClient(where),
      board: where.board,
      secrets: { key: where.key, origin: where.origin },
      base: opts.base,
      date: opts.date,
      message: opts.message,
      dryRun: opts.dryRun,
    });
    process.stdout.write((opts.json ? JSON.stringify(result, null, 2) : report) + "\n");
    return 0;
  } catch (e) {
    // Our own messages, or what git said; never a fetch error's text, which
    // could quote a header (fetchFile passes on only the error's kind).
    const said = e instanceof CannotRun ? e.message : e && e.stderr ? `git: ${String(e.stderr).trim()}` : `failed (${(e && e.name) || "error"})`;
    process.stderr.write(`harness-export: ${said}\n`);
    return 3;
  }
}

// Run as a script (a plugin folder reached through a link included).
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
