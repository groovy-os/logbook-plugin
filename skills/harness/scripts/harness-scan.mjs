#!/usr/bin/env node
// Reads a repo's files for `/logbook:harness init` and `import`, and makes the
// trim branch. No dependencies, and no network: the harness itself is read
// and written by the agent through the Logbook MCP tools; this script only
// takes a saved get_harness answer as input.
//
//   node harness-scan.mjs init   [repo] --harness <file|-> [--board <slug> --board-name <name>]
//                                [--with <path>]... [--linked <owner/name>]... [--confirmed] [--date <YYYY-MM-DD>] [--json]
//   node harness-scan.mjs import [repo] --harness <file|-> [--board <slug> --board-name <name>]
//                                [--file <path>]... [--date <YYYY-MM-DD>] [--json]
//   node harness-scan.mjs trim   [repo] --board <slug> --moved <section id>... --expect <path>=<sha256>...
//                                [--file <path>]... [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] [--json]
//
// init and import only read: they never write to the repo. trim is the one
// command that writes, and only on a new branch in a new worktree.
//
// Exit codes: 0 done, 3 could not run (bad arguments, not a git repo, a file
// outside the repo, a trim that would not match what was imported).
//
// Every rule lives in harness-init-rules.mjs and harness-import-rules.mjs.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, lstatSync, realpathSync, existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repoFacts, buildPack, planInit, renderInitReport, MANIFESTS } from "./harness-init-rules.mjs";
import { planImport, renderImportReport, trimFile } from "./harness-import-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TEMPLATES_DIR = join(HERE, "..", "references", "templates");

const USAGE = `usage:
  node harness-scan.mjs init   [repo] --harness <file|-> [--board <slug> --board-name <name>]
                               [--with <path>]... [--linked <owner/name>]... [--confirmed] [--date <YYYY-MM-DD>] [--json]
  node harness-scan.mjs import [repo] --harness <file|-> [--board <slug> --board-name <name>]
                               [--file <path>]... [--date <YYYY-MM-DD>] [--json]
  node harness-scan.mjs trim   [repo] --board <slug> --moved <section id>... --expect <path>=<sha256>...
                               [--file <path>]... [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] [--json]

  repo            a path inside the repo (default: current directory)
  --with <path>   init: also read another of the board's repos (a checkout); repeat
  --linked <repo> init: a repo linked to the board whose checkout isn't here; repeat
  --harness <f>   init/import, required: the get_harness answer saved as JSON
                  (- for stdin). A board with no harness answers "entries": [].
  --confirmed     init: the person said yes to adding to an existing harness
  --file <path>   import/trim: the agent file(s) to import, repo-relative
                  (default: CLAUDE.md, AGENTS.md and .claude/CLAUDE.md, those present)
  --moved <id>    trim, required: a section whose entry the harness now holds
                  (e.g. CLAUDE.md#4); repeat. Only these leave the file.
  --board <slug>  trim: the board the pointer names. init/import: with --board-name,
                  counts the core file's header exactly (else a long name is reserved)
  --board-name <n> init/import: the board's name, as list_boards gives it
  --expect <p>=<h> trim, required: each file's sha256 from import's file_hashes; the
                  trim refuses a file that changed since it was imported
  --base <branch> trim: the branch to cut from (default: origin's default branch)
  --json          print the full result as JSON

Exit codes: 0 done, 3 could not run.`;

class CannotRun extends Error {}

const AGENT_FILES = ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"];
const README_NAMES = ["README.md", "readme.md", "Readme.md", "README", "README.markdown", "README.txt"];
const PRESENCE = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json", "tsconfig.json"];
const FILE_MAX = 256 * 1024;

function parseArgs(argv) {
  const opts = { cmd: null, repo: ".", with: [], linked: [], harness: null, confirmed: false, files: [], moved: [], expect: [], boardName: null, board: null, base: null, date: null, message: null, json: false, help: false };
  const takes = { "--with": "with", "--linked": "linked", "--file": "files", "--moved": "moved", "--expect": "expect" };
  const single = { "--harness": "harness", "--board": "board", "--board-name": "boardName", "--base": "base", "--date": "date", "--message": "message" };
  let repoSeen = false;
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let val = null;
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq > 0) {
      val = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const next = () => {
      if (val !== null) return val;
      if (i + 1 >= argv.length) throw new CannotRun(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--json") opts.json = true;
    else if (a === "--confirmed") opts.confirmed = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (takes[a]) {
      const v = next();
      if (!v) throw new CannotRun(`${a} needs a value`);
      opts[takes[a]].push(v);
    } else if (single[a]) {
      const v = next();
      if (!v) throw new CannotRun(`${a} needs a value`);
      opts[single[a]] = v;
    } else if (a.startsWith("-") && a !== "-") throw new CannotRun(`unknown option ${a}`);
    else if (opts.cmd === null) opts.cmd = a;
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

/** The repo's top folder (the path itself when it isn't in git). */
function topOf(path) {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new CannotRun(`no such folder: ${path}`);
  return tryGit(abs, ["rev-parse", "--show-toplevel"]) ?? abs;
}

/** `owner/name` from origin's URL, else the folder's name. */
export function repoName(top) {
  const url = tryGit(top, ["remote", "get-url", "origin"]);
  const m = url && url.match(/[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
  return m ? m[1] : basename(top);
}

// Read a repo file if it is a regular file (or a link that stays inside the
// repo) of a sane size. Returns { text, real } or null.
function readInside(top, rel) {
  const abs = join(top, rel);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return null;
  }
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    return null; // a dangling link
  }
  // Every read, link or not, must resolve inside the repo: a linked folder
  // (.claude -> elsewhere) leads out just as a linked file does.
  const realTop = realpathSync(top);
  if (!real.startsWith(realTop + sep)) return null;
  const rst = lstatSync(real);
  if (!rst.isFile() || rst.size > FILE_MAX) return null;
  return { text: readFileSync(real, "utf8"), real };
}

/** The repo-relative path of `file`, refusing one outside the repo. */
function insidePath(top, file) {
  const abs = isAbsolute(file) ? file : join(top, file);
  const rel = relative(top, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new CannotRun(`${file} is outside the repo`);
  return rel.split(sep).join("/");
}

/**
 * What init and import read from one repo: README, package manifests and the
 * agent files (each read once: a CLAUDE.md that links to AGENTS.md is noted
 * as an alias, not read twice). Returns { repo, top, files: [{ path, text,
 * agent? }], aliases: [{ path, of }], present: [names] }.
 */
export function scanRepo(path, { agentFiles = AGENT_FILES } = {}) {
  const top = topOf(path);
  const files = [];
  const aliases = [];
  const seen = new Map();
  const readme = README_NAMES.find((n) => readInside(top, n));
  if (readme) files.push({ path: readme, text: readInside(top, readme).text });
  for (const m of Object.keys(MANIFESTS)) {
    const r = readInside(top, m);
    if (r) files.push({ path: m, text: r.text });
  }
  // Real files first, so a CLAUDE.md that links to AGENTS.md is the alias.
  const isLink = (a) => {
    try {
      return lstatSync(join(top, a)).isSymbolicLink();
    } catch {
      return false;
    }
  };
  for (const a of [...agentFiles.filter((a) => !isLink(a)), ...agentFiles.filter(isLink)]) {
    const r = readInside(top, a);
    if (!r) continue;
    if (seen.has(r.real)) {
      aliases.push({ path: a, of: seen.get(r.real) });
      continue;
    }
    seen.set(r.real, a);
    files.push({ path: a, text: r.text, agent: true });
  }
  const present = PRESENCE.filter((n) => existsSync(join(top, n)));
  return { repo: repoName(top), top, files, aliases, present };
}

/** The starter templates from references/templates. */
export function loadTemplates(dir = TEMPLATES_DIR) {
  const read = (n) => readFileSync(join(dir, n), "utf8");
  return {
    product: read("product.md"),
    architecture: read("architecture.md"),
    design: read("design.md"),
    rules: Object.fromEntries(["core", "plan", "build", "design", "review"].map((k) => [k, read(`rules-${k}.md`)])),
    skill: read("skill-stub.md"),
  };
}

function readHarness(arg, cmd) {
  // Required: without the board's harness, init can't know to ask first and
  // import can't find duplicates or contradictions.
  if (arg === null)
    throw new CannotRun(
      `${cmd} needs --harness <file>: save get_harness's answer first (a board with no harness answers "entries": [])`,
    );
  let text;
  try {
    text = arg === "-" ? readFileSync(0, "utf8") : readFileSync(arg, "utf8");
  } catch (e) {
    throw new CannotRun(`cannot read --harness ${arg}: ${e.message}`);
  }
  let h;
  try {
    h = JSON.parse(text);
  } catch {
    throw new CannotRun(`--harness ${arg} is not JSON (save get_harness's answer as it came)`);
  }
  if (!h || typeof h !== "object" || !Array.isArray(h.entries)) throw new CannotRun(`--harness ${arg} has no "entries" list`);
  return h;
}

const today = () => new Date().toISOString().slice(0, 10);

/** A file's content hash, as import reports it and trim checks it. */
export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// The board, for counting core.md's header exactly: both or neither.
function boardOf(opts) {
  if (opts.boardName && !opts.board) throw new CannotRun("--board-name needs --board <slug> too");
  return opts.board && opts.boardName ? { slug: opts.board, name: opts.boardName } : null;
}

function runInit(opts) {
  const scans = [opts.repo, ...opts.with].map((p) => scanRepo(p));
  const facts = scans.map(repoFacts);
  const pack = buildPack({ facts, linked: opts.linked, templates: loadTemplates(), date: opts.date ?? today() });
  const plan = planInit({ pack, harness: readHarness(opts.harness, "init"), confirmed: opts.confirmed, board: boardOf(opts) });
  const report = renderInitReport(plan, facts);
  return { result: { ...plan, repos: facts.map((f) => f.repo).sort(), report }, report };
}

function importFiles(top, files) {
  if (files.length) {
    return files.map((f) => {
      const path = insidePath(top, f);
      const r = readInside(top, path);
      if (!r) throw new CannotRun(`cannot read ${path} (missing, a link out of the repo, or over ${FILE_MAX / 1024} KiB)`);
      return { path, text: r.text };
    });
  }
  return scanRepo(top).files.filter((f) => f.agent).map(({ path, text }) => ({ path, text }));
}

function runImport(opts) {
  const harness = readHarness(opts.harness, "import");
  const top = topOf(opts.repo);
  const files = importFiles(top, opts.files);
  if (files.length === 0) throw new CannotRun(`no ${AGENT_FILES.join(", ")} in ${top}; name one with --file`);
  const date = opts.date ?? today();
  const plan = planImport({ files, harness, date, board: boardOf(opts) });
  const report = renderImportReport(plan);
  // The preview assumes every entry in `creates` reaches the harness.
  const moved = plan.creates.map((e) => e.source);
  const trimPreview = files.map((f) => {
    const t = trimFile({ path: f.path, text: f.text, board: "<board>", date, moved });
    return { path: f.path, sha256: sha256(f.text), changed: t.changed, chars_before: f.text.length, chars_after: t.changed ? t.text.length : f.text.length, removed: t.removed, kept: t.kept };
  });
  // Trim checks these, so its --moved ids can't land on a file that changed.
  const fileHashes = Object.fromEntries(files.map((f) => [f.path, sha256(f.text)]));
  return { result: { ...plan, files: files.map((f) => f.path), file_hashes: fileHashes, trim_preview: trimPreview, report }, report };
}

/** origin's default branch: origin/HEAD, else ls-remote, else main. */
function defaultBase(top) {
  const head = tryGit(top, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head.replace(/^origin\//, "");
  const ls = tryGit(top, ["ls-remote", "--symref", "origin", "HEAD"]);
  const m = ls && ls.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
  return m ? m[1] : "main";
}

/** The first free `harness/trim-<date>[-n]` branch and its sibling folder. */
function freeBranch(top, date) {
  for (let n = 1; n < 100; n++) {
    const branch = `harness/trim-${date}${n === 1 ? "" : `-${n}`}`;
    const folder = join(dirname(top), `${basename(top)}-harness-trim-${date}${n === 1 ? "" : `-${n}`}`);
    const local = tryGit(top, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    const remote = tryGit(top, ["ls-remote", "--heads", "origin", branch]);
    if (!local && !remote && !existsSync(folder)) return { branch, folder };
  }
  throw new CannotRun("no free harness/trim branch name for that date");
}

function runTrim(opts) {
  if (!opts.board) throw new CannotRun("trim needs --board <slug>: the board the pointer names");
  if (opts.moved.length === 0)
    throw new CannotRun("trim needs --moved <section id> for each section whose entry the harness now holds");
  const expected = new Map();
  for (const x of opts.expect) {
    const m = x.match(/^(.+)=([0-9a-f]{64})$/);
    if (!m) throw new CannotRun(`--expect ${x}: give <path>=<sha256>, from import's file_hashes`);
    expected.set(m[1], m[2]);
  }
  const top = tryGit(resolve(opts.repo), ["rev-parse", "--show-toplevel"]);
  if (!top) throw new CannotRun(`${opts.repo} is not in a git repo`);
  if (!tryGit(top, ["remote", "get-url", "origin"])) throw new CannotRun("the repo has no origin remote to cut the trim from");
  const base = opts.base ?? defaultBase(top);
  const date = opts.date ?? today();
  try {
    git(top, ["fetch", "--quiet", "origin", base]);
  } catch (e) {
    throw new CannotRun(`cannot fetch origin ${base}: ${String(e.stderr || e.message).trim()}`);
  }
  const working = importFiles(top, opts.files);
  if (working.length === 0) throw new CannotRun(`no ${AGENT_FILES.join(", ")} in ${top}; name one with --file`);
  // The --moved ids are section numbers in the text that was imported: a file
  // changed since would shift them onto sections that never moved.
  for (const f of working) {
    const want = expected.get(f.path);
    if (!want) throw new CannotRun(`trim needs --expect ${f.path}=<sha256>, from import's file_hashes`);
    if (sha256(f.text) !== want)
      throw new CannotRun(`${f.path} changed since it was imported: run import again and settle its sections before trimming`);
  }
  const unknownExpect = [...expected.keys()].filter((p) => !working.some((f) => f.path === p));
  if (unknownExpect.length) throw new CannotRun(`--expect ${unknownExpect.join(", ")}: not a file this trim reads`);

  // The trim is cut from origin/<base>, so it must remove exactly what the
  // import read: refuse when the working copy differs from the base's.
  const trims = [];
  const matched = new Set();
  for (const f of working) {
    if (lstatSync(join(top, f.path)).isSymbolicLink())
      throw new CannotRun(`${f.path} is a link: trim the file it points to instead`);
    let baseText;
    try {
      baseText = git(top, ["show", `origin/${base}:${f.path}`]);
    } catch {
      throw new CannotRun(`${f.path} is not on origin/${base}: commit and merge it before trimming`);
    }
    if (baseText !== f.text)
      throw new CannotRun(`${f.path} here differs from origin/${base}: import and trim the same text (pull, or push and merge your change, first)`);
    const t = trimFile({ path: f.path, text: f.text, board: opts.board, date, moved: opts.moved });
    if (t.changed) trims.push({ path: f.path, ...t });
    for (const id of t.removed) matched.add(id);
  }
  // A --moved id that names no movable section is a typo, not a no-op.
  const unknown = opts.moved.filter((id) => !matched.has(id));
  if (unknown.length) throw new CannotRun(`--moved ${unknown.join(", ")}: no such imported section in ${working.map((f) => f.path).join(", ")}`);
  if (trims.length === 0) return { result: { changed: false, branch: null, files: [] }, report: "Nothing to trim: every section stays in the file." };

  const { branch, folder } = freeBranch(top, date);
  git(top, ["worktree", "add", "--quiet", "--no-track", "-b", branch, folder, `origin/${base}`]);
  for (const t of trims) writeFileSync(join(folder, t.path), t.text);
  const paths = trims.map((t) => t.path);
  const message = opts.message ?? `harness: trim ${paths.join(", ")} to a pointer to the ${opts.board} board's harness`;
  git(folder, ["add", "--", ...paths]);
  git(folder, ["commit", "--quiet", "-m", message, "--", ...paths]);
  const commit = git(folder, ["rev-parse", "HEAD"]).trim();
  const result = { changed: true, branch, worktree: folder, base, commit, files: trims.map((t) => ({ path: t.path, removed: t.removed, kept: t.kept, includes: t.includes, chars: t.text.length })) };
  const report = [
    `Trim committed on \`${branch}\` in ${folder} (from origin/${base}), one commit:`,
    ...trims.map((t) => `- \`${t.path}\`: ${t.removed.length} moved to the harness, ${t.kept.length} kept, now ${t.text.length} characters`),
    "",
    `Nothing is pushed. Push with \`git -C ${folder} push -u origin refs/heads/${branch}:refs/heads/${branch}\`.`,
    `Once the pull request is open, the folder can go: \`git worktree remove ${folder}\` (the branch stays).`,
  ].join("\n");
  return { result, report };
}

export function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.help || opts.cmd === null) {
      process.stdout.write(USAGE + "\n");
      return opts.help ? 0 : 3;
    }
    const run = { init: runInit, import: runImport, trim: runTrim }[opts.cmd];
    if (!run) throw new CannotRun(`unknown command ${opts.cmd}`);
    const { result, report } = run(opts);
    process.stdout.write((opts.json ? JSON.stringify(result, null, 2) : report) + "\n");
    return 0;
  } catch (e) {
    if (e instanceof CannotRun) {
      process.stderr.write(`harness-scan: ${e.message}\n`);
      return 3;
    }
    process.stderr.write(`harness-scan: ${e.stack || e.message}\n`);
    return 3;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
