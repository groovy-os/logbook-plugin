#!/usr/bin/env node
// Loads a board's harness into a session. No dependencies.
//
//   node harness-load.mjs core            the always-on core (the SessionStart hook)
//   node harness-load.mjs <stage key>     one stage: plan, build, design, review,
//                                         or a custom stage's key
//
// A repo may hold a copy of the core, written by `/logbook:harness export`. The
// core is fetched and its gates are read all the same; only its text is left
// out, for one line, and only at a session's start where everything it can check
// says the session reads that very text (the core that was fetched, or the cached
// one when Logbook can't be reached) in the project's CLAUDE.md, or in an AGENTS.md
// it really imports. A copy that differs gets one line too, before the core. Any
// doubt it can see prints the core as if there were no copy: twice is the safe
// side (coreInSession in harness-rules.mjs).
//
// Prints the file as markdown; the cached copy marked stale when Logbook can't
// be reached; one "Harness unavailable" line when it can't and there is no
// cached copy; or nothing when there is no harness to load (the board's
// harness is empty, or no board or no key can be found). Always exits 0, and
// never takes longer than TOTAL_BUDGET_MS: a session must start whatever
// happens here.
//
// As the SessionStart hook (its input on stdin says so) it prints one thing
// more, after the core: a short card with the board, the session's id, the logs
// it has claimed and what to do first (skills/_shared/scripts/session-rules.mjs).
// The card comes whenever a board and a key were found, with or without a
// harness, and never in a run by hand. Nothing in it can stop the core. A forked
// session gets both as a resumed one does, and a line in its card says that the
// card replaces the first session's, which its conversation still holds.
//
// Inputs:
//   LOGBOOK_API_KEY      the key to send, to the server of the person's own
//                        `logbook` MCP entry, else the hosted Logbook;
//                        otherwise that entry's bearer header. The entry is
//                        read by this script from the person's own Claude
//                        Code config ($CLAUDE_CONFIG_DIR/.claude.json or
//                        ~/.claude.json: local scope, then user scope; in
//                        a linked git worktree, the local scope of the
//                        repo's main checkout as well). In a command an agent
//                        runs, where none of these gives a key and nor does the
//                        command line below: the entry filed under the folder
//                        its session was started in (sessionServer in
//                        harness-io.mjs). Last, in a session's start too: the
//                        entry filed under the top folder of the repo this
//                        folder is in (topServer). A repo's .mcp.json is never
//                        read, and nothing is ${VAR}-expanded.
//   the `logbook` command line, only when there is no key and a board is named:
//                        `logbook harness …`, with the sign-in the person made
//                        with it (cliFor in harness-io.mjs). When it isn't
//                        there, isn't signed in, fails or is slow, nothing is
//                        printed, as with no key at all.
//   LOGBOOK_BOARD        and .logbook/logbook.json (its board only; its server
//                        is only compared with the key's), through the shared
//                        board resolver (skills/_shared/scripts/board.sh); else the
//                        board in the MCP URL (/api/mcp/<slug>)
//   CLAUDE_PROJECT_DIR   the repo (default: the current directory). Claude Code
//                        sets it for a hook, not for the commands an agent runs
//   CLAUDE_CODE_SESSION_ID  set by Claude Code for the commands an agent runs:
//                        it names the session's transcript, whose first record
//                        says where the session was started
//   CLAUDE_CODE_DISABLE_CLAUDE_MDS, and settings.json in the person's Claude
//                        Code config and in .claude/ (settings.local.json too) of
//                        the project, its checkout and that one's main checkout:
//                        only whether one may keep the session from reading
//                        CLAUDE.md, so that a copy of the core there doesn't count
//   the hook's `cwd` and `transcript_path`
//                        where the session's shell is, and the folder the session
//                        itself is in, by the name its transcript is kept under
//                        (the transcript isn't read). They decide whose CLAUDE.md
//                        it reads: CLAUDE_PROJECT_DIR stays where it started
//   LOGBOOK_HARNESS_DEBUG=1  say on stderr why nothing was printed
//
// The cache is ~/.logbook/harness/<server host>/<board>/. It holds the files
// and their ETags, never the key. The key is never written to stdout or
// stderr: no message here carries it, nor any error text that could. A key
// goes only to the person's own Logbook server, never one a repo file names
// (see resolveServer). This file only does the I/O (the key, the board and
// the fetch are harness-io.mjs's, shared with harness-export.mjs); every
// decision is in harness-rules.mjs.

import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  CLI_TIMEOUT_MS,
  TOTAL_BUDGET_MS,
  besideCopy,
  cachePath,
  cliHarness,
  conditionalHeader,
  coreInSession,
  decide,
  exportedAgentFile,
  harnessUrl,
  isEmptyHarness,
  mismatchNote,
  parseCache,
  parseTarget,
  resolveBoard,
  resolveServer,
} from "./harness-rules.mjs";
import { askCli, checkoutOf, cliFor, fetchFile, mainCheckout, readBoard, readMcpConfig, sessionServer, topServer } from "./harness-io.mjs";
import { gatesIn, parseHookInput, sessionId, startCard, startedFor } from "../../_shared/scripts/session-rules.mjs";
import { forgetOld, loadSession, remember } from "../../_shared/scripts/session-store.mjs";

const debug = process.env.LOGBOOK_HARNESS_DEBUG === "1";
const say = (msg) => {
  if (debug) process.stderr.write(`harness-load: ${msg}\n`);
};

function readCache(file) {
  try {
    return parseCache(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** How much of an agent file is read: enough for a core at its top, or an `@AGENTS.md` line further down. */
const HEAD_BYTES = 64 * 1024;

/**
 * The first HEAD_BYTES of the plain file at `path`, and the size of the whole:
 * { text, size }, or null. It is opened without blocking, so a FIFO or a folder
 * by that name can't hold the session up.
 */
function readHead(path) {
  let fd = null;
  try {
    if (!statSync(path).isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
    const buf = Buffer.alloc(HEAD_BYTES);
    return { text: buf.toString("utf8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0)), size: fstatSync(fd).size };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * One of the project's agent files, as { text, size, link, path }, or null. A link is
 * followed inside the project only: Claude Code asks before it reads elsewhere.
 * One that names a place elsewhere isn't looked up at all, since on a network
 * path that could hold the session up.
 */
function agentFile(dir, name) {
  try {
    const at = join(dir, name);
    const root = realpathSync(dir);
    const inside = (path) => [dir, root].some((folder) => path.startsWith(folder + sep));
    const link = lstatSync(at).isSymbolicLink();
    if (link && !inside(resolve(dir, readlinkSync(at)))) return null;
    const path = realpathSync(at);
    const head = path.startsWith(root + sep) ? readHead(path) : null;
    return head && { ...head, link, path };
  } catch {
    return null;
  }
}

/** Where the session is, for coreInSession: the project's folder and the hook's `cwd`, as real paths, and the checkout each is in. */
function foldersOf(dir, input) {
  const real = (path) => {
    try {
      return typeof path === "string" && isAbsolute(path) ? realpathSync(path) : null;
    } catch {
      return null;
    }
  };
  const [project, cwd] = [real(resolve(dir)), real(input && input.cwd)];
  const [projectTop, cwdTop] = [project, cwd].map((at) => at && checkoutOf(at));
  // A `.git` that isn't a folder belongs to a linked checkout, whose local settings are kept in the main one.
  const main = projectTop && mainCheckout(projectTop);
  const lost = Boolean(projectTop && !main && !lstatSync(join(projectTop, ".git")).isDirectory());
  return { project, cwd, projectTop, cwdTop, main, lost };
}

/**
 * Does this session read `core` in the project's own files: coreInSession's
 * answer, or undefined when no file holds a copy, or looking failed, which must
 * never cost the session its core. Everything the answer rests on is gathered
 * here. The hook's input is waited for only when there is a copy.
 */
async function copyInRepo(dir, board, core, waitForInput) {
  try {
    const files = { "CLAUDE.md": agentFile(dir, "CLAUDE.md"), "AGENTS.md": agentFile(dir, "AGENTS.md") };
    if (!exportedAgentFile({ "CLAUDE.md": files["CLAUDE.md"]?.text, "AGENTS.md": files["AGENTS.md"]?.text }, board, core)) return undefined;
    const input = waitForInput ? await waitForInput() : null;
    const folders = foldersOf(dir, input);
    const own = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const places = [dir, folders.projectTop, folders.main].filter(Boolean).flatMap((folder) => ["settings.json", "settings.local.json"].map((name) => join(folder, ".claude", name)));
    const settings = [...new Set([...places, join(own, "settings.json")])].map((file) => readHead(file)?.text);
    const found = coreInSession({ board, core, files, input, folders, settings, env: process.env });
    say(`an exported copy of the core: ${found.sure ? "not printed again" : "printed all the same"} (${found.because})`);
    return found;
  } catch (err) {
    say(`could not look for an exported copy (${(err && err.name) || "error"})`);
    return undefined;
  }
}

function writeCache(file, text) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    say(`could not write the cache: ${err.message}`);
  }
}

/** How long to wait for a hook's input once everything else is done. */
const STDIN_GRACE_MS = 300;

/**
 * The SessionStart hook's input, or null: read by hand, or from a skill, there
 * is none, and what stdin is then (a terminal, a pipe nobody closes) must not
 * hold the load up. So it is read beside the rest, and waited for only a
 * moment at the end.
 */
function hookInput() {
  if (process.stdin.isTTY) return () => Promise.resolve(null);
  let text = "";
  const whole = new Promise((resolve) => {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => {
      if (text.length < 1 << 20) text += d;
    });
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", () => resolve(""));
  });
  return async () => {
    const got = await Promise.race([whole, new Promise((r) => setTimeout(() => r(text), STDIN_GRACE_MS))]);
    const input = parseHookInput(got);
    return input && input.hook_event_name === "SessionStart" ? input : null;
  };
}

/** The core as Logbook has it, before anything is cut off it; "" when the board has none, null when it couldn't be read. */
function coreText(response, cache) {
  if (response.status === 200) return response.body;
  if (cache) return cache.markdown;
  return response.status === 304 ? "" : null;
}

/**
 * The card for this session, or "": not a session's start, or it failed. The
 * gates the core asks for (session-rules.mjs) are remembered here, where the
 * core is at hand: `core` is its text, "" for a board with none, and null when
 * it couldn't be read, which changes nothing. `cli`: it came through the
 * command line, so the session may have no Logbook tools of its own.
 */
async function card(waitForInput, board, core, cli) {
  try {
    const input = await waitForInput();
    if (!input) return "";
    const session = sessionId({ env: process.env, input });
    forgetOld();
    let state = loadSession(session);
    const on = core === null ? state.gates : gatesIn(core);
    if (session && core !== null && (on.join() !== state.gates.join() || (on.length && state.board !== board))) {
      if (remember(session, [{ kind: "gate", board, on }])) state = loadSession(session);
    }
    if (session && state.cli !== cli) remember(session, [{ kind: "cli", on: cli }]);
    return startCard({ board, session, logs: state.logs, started: startedFor(process.env), gated: state.gates.includes("log-first"), lifted: state.lifted, cli, forked: input.source === "fork" });
  } catch (err) {
    say(`no card (${(err && err.name) || "error"})`);
    return "";
  }
}

/**
 * Print the file `out` decided on, then the card. For the core, `dir` is where
 * to look for the repo's own copy of it, and `old` says why the core is the
 * cached one (besideCopy). The gates and the card come from `core` whatever is printed.
 */
async function print(out, { target, dir, waitForInput, board, core, old = null, cli = false }) {
  if (target.kind === "core" && !isEmptyHarness(core)) {
    out = besideCopy(out, await copyInRepo(dir, board, core, waitForInput), old);
  }
  // The core first: the card can fail, or wait, without it.
  if (out.print) process.stdout.write(out.print.endsWith("\n") ? out.print : `${out.print}\n`);
  else say("no harness to print");
  const more = waitForInput ? await card(waitForInput, board, core, cli) : "";
  if (more) process.stdout.write(out.print ? `\n${more}` : more);
}

/** No key: the same file through the person's command line, which keeps the cache itself. False when it had no answer. */
async function throughCli(target, dir, mcp, waitForInput) {
  const cli = await cliFor(dir, mcp);
  if (!cli) return false;
  const what = target.kind === "core" ? "core" : target.key;
  const file = cliHarness(await askCli(cli, ["harness", what, "--board", cli.board, "--json"], CLI_TIMEOUT_MS), cli.board);
  if (!file) return false;
  const now = new Date().toISOString();
  const old = file.stale ? { fetchedAt: file.fetchedAt, failure: { kind: "network" } } : null;
  const out = old
    ? decide({ target, cache: { etag: null, fetched_at: old.fetchedAt, markdown: file.markdown }, response: { failure: old.failure }, now })
    : decide({ target, cache: null, response: { status: 200, etag: null, body: file.markdown }, now });
  await print(out, { target, dir, waitForInput, board: cli.board, core: file.markdown, old, cli: true });
  return true;
}

async function main(argv) {
  const target = parseTarget(argv[0]);
  if (!target) {
    process.stderr.write("usage: node harness-load.mjs core | <stage key>   (plan, build, design, review)\n");
    return;
  }
  const waitForInput = target.kind === "core" ? hookInput() : null;
  const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const envKey = process.env.LOGBOOK_API_KEY || "";

  // Where, with which key. Reading the config is a file read: no command
  // runs, so nothing can print the key.
  const mcp = readMcpConfig(dir);
  let server = resolveServer({ envKey, mcp });
  if (server.skip) {
    if (server.skip === "no-key" && (await throughCli(target, dir, mcp, waitForInput))) return;
    // Last: whatever answers without it keeps its answer.
    const started = sessionServer(mcp);
    const last = started || topServer(mcp);
    if (!last) {
      say(`nothing to load (${server.skip})`);
      return;
    }
    say(`the logbook entry is the one filed under the ${started ? "folder this session was started in" : "top folder of this repository"}`);
    server = last;
  }
  // board.sh checks a repo file's server against the one the key goes to.
  const found = resolveBoard({ bs: await readBoard(dir, server.origin), boardUrl: server.boardUrl });
  if (found.mismatch) {
    process.stdout.write(mismatchNote(found.mismatch, server.origin));
    return;
  }
  if (!found.board) {
    say("nothing to load (no-board)");
    return;
  }
  const where = { ...server, board: found.board };

  const file = join(homedir(), ...cachePath(where.origin, where.board, target));
  const cache = readCache(file);
  const response = await fetchFile(harnessUrl(where.origin, where.board, target), where.key, conditionalHeader(cache));
  if (response.failure || response.status !== 200) say(`fetch: ${response.failure ? response.failure.kind : `HTTP ${response.status}`}`);

  const out = decide({ target, cache, response, now: new Date().toISOString() });
  if (out.remove) rmSync(file, { force: true });
  if (out.write) writeCache(file, out.write);
  const current = response.status === 200 || response.status === 304;
  const old = cache && !current ? { fetchedAt: cache.fetched_at, failure: response.failure || { status: response.status } } : null;
  await print(out, { target, dir, waitForInput, board: where.board, core: coreText(response, cache), old });
}

// Whatever happens, stop in time and exit 0.
setTimeout(() => {
  say("out of time");
  process.exit(0);
}, TOTAL_BUDGET_MS).unref();

main(process.argv.slice(2))
  .catch((err) => say(`failed (${(err && err.name) || "error"})`))
  // Let stdout drain first (a pipe is asynchronous on macOS), then stop:
  // an idle keep-alive socket must not hold the session up.
  .finally(() => process.stdout.write("", () => process.exit(0)));
