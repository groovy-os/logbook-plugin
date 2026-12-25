#!/usr/bin/env node
// Loads a board's harness into a session. No dependencies.
//
//   node harness-load.mjs core            the always-on core (the SessionStart hook)
//   node harness-load.mjs <stage key>     one stage: plan, build, design, review,
//                                         or a custom stage's key
//
// A repo may hold a copy of the core, written by `/logbook:harness export`. The
// core is fetched and its gates are read all the same; only its text is left
// out, for one line, and only when the file the session reads (the project's
// CLAUDE.md, or an AGENTS.md it really imports) holds the very core that was
// fetched, or the cached one when Logbook can't be reached. A copy that
// differs gets one line too, before the core. In any case of doubt the core
// prints as if there were no copy: twice is the safe side.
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
// harness, and never in a run by hand. Nothing in it can stop the core.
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
//                        harness-io.mjs). A repo's .mcp.json is never read, and
//                        nothing is ${VAR}-expanded.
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
//                        Code config and the project's .claude/ (settings.local.json
//                        too): only whether one may keep the session from reading
//                        CLAUDE.md, so that a copy of the core there doesn't count
//   LOGBOOK_HARNESS_DEBUG=1  say on stderr why nothing was printed
//
// The cache is ~/.logbook/harness/<server host>/<board>/. It holds the files
// and their ETags, never the key. The key is never written to stdout or
// stderr: no message here carries it, nor any error text that could. A key
// goes only to the person's own Logbook server, never one a repo file names
// (see resolveServer). This file only does the I/O (the key, the board and
// the fetch are harness-io.mjs's, shared with harness-export.mjs); every
// decision is in harness-rules.mjs.

import { closeSync, constants, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import {
  CLI_TIMEOUT_MS,
  TOTAL_BUDGET_MS,
  besideCopy,
  cachePath,
  cliHarness,
  conditionalHeader,
  decide,
  exportedAgentFile,
  harnessUrl,
  isEmptyHarness,
  mayLeaveOutAgentFiles,
  mismatchNote,
  parseCache,
  parseTarget,
  resolveBoard,
  resolveServer,
} from "./harness-rules.mjs";
import { askCli, cliFor, fetchFile, readBoard, readMcpConfig, sessionServer } from "./harness-io.mjs";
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
 * The first HEAD_BYTES of the plain file at `path`, as text, or null. It is
 * opened without blocking, so a FIFO or a folder by that name can't hold the
 * session up.
 */
function readHead(path) {
  let fd = null;
  try {
    if (!statSync(path).isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0));
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** One of the project's agent files, a link followed, but not out of the project: Claude Code asks before it reads there. */
function agentFile(dir, name) {
  try {
    const path = realpathSync(join(dir, name));
    return path.startsWith(realpathSync(dir) + sep) ? readHead(path) : null;
  } catch {
    return null;
  }
}

/**
 * The copy of `core` this session gets from the project's own files
 * (exportedAgentFile), or null: also when a setting may keep Claude Code from
 * reading them, and when looking fails, which must never cost the session its core.
 */
function copyInRepo(dir, board, core) {
  try {
    if (process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS) return null;
    const own = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const settings = [join(dir, ".claude", "settings.json"), join(dir, ".claude", "settings.local.json"), join(own, "settings.json")];
    if (settings.some((file) => mayLeaveOutAgentFiles(readHead(file)))) return null;
    return exportedAgentFile({ "CLAUDE.md": agentFile(dir, "CLAUDE.md"), "AGENTS.md": agentFile(dir, "AGENTS.md") }, board, core);
  } catch (err) {
    say(`could not look for an exported copy (${(err && err.name) || "error"})`);
    return null;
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
    return startCard({ board, session, logs: state.logs, started: startedFor(process.env), gated: state.gates.includes("log-first"), lifted: state.lifted, cli });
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
    const copy = copyInRepo(dir, board, core);
    if (copy) say(`${copy.name} holds an exported copy of the core: ${copy.same ? "the same, so not printed again" : "not the same"}`);
    out = besideCopy(out, copy, old);
  }
  // The core first and at once: the card can fail, or wait, without it.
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
    if (!started) {
      say(`nothing to load (${server.skip})`);
      return;
    }
    say("the logbook entry is the one filed under the folder this session was started in");
    server = started;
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
