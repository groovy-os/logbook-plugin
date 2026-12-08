#!/usr/bin/env node
// Loads a board's harness into a session. No dependencies.
//
//   node harness-load.mjs core            the always-on core (the SessionStart hook)
//   node harness-load.mjs <stage key>     one stage: plan, build, design, review,
//                                         or a custom stage's key
//
// The core is not loaded only on proof that the session already gets it from
// the repo: the project's CLAUDE.md (a link followed) holds this board's
// exported core, or really imports an AGENTS.md that does (exportedAgentFile
// in harness-rules.mjs says what counts as proof). One line says so instead,
// naming the snapshot's date, and nothing is fetched. In any case of doubt
// the core loads: twice is the safe side. A stage still loads. Checked once
// the key and the board are found, so with neither nothing is printed.
//
// Prints the file as markdown; the cached copy marked stale when Logbook can't
// be reached; one "Harness unavailable" line when it can't and there is no
// cached copy; or nothing when there is no harness to load (the board's
// harness is empty, or no board or no key can be found). Always exits 0, and
// never takes longer than TOTAL_BUDGET_MS: a session must start whatever
// happens here.
//
// Inputs:
//   LOGBOOK_API_KEY      the key to send, to the server of the person's own
//                        `logbook` MCP entry, else the hosted Logbook;
//                        otherwise that entry's bearer header. The entry is
//                        read by this script from the person's own Claude
//                        Code config ($CLAUDE_CONFIG_DIR/.claude.json or
//                        ~/.claude.json: local scope, then user scope). A
//                        repo's .mcp.json is never read, and nothing is
//                        ${VAR}-expanded. The local-scope entry is the one
//                        filed under the project folder, else under the
//                        folder this session was started in; then user
//                        scope; then the local-scope entry under the main
//                        checkout of the git worktree the project folder is
//                        in. So it is found from a worktree somewhere else
//                        (readMcpConfig in harness-io.mjs), and
//                        LOGBOOK_API_KEY goes to that same entry's server.
//   LOGBOOK_BOARD        and .logbook/logbook.json (its board only; its server
//                        is only compared with the key's), through the shared
//                        board resolver (skills/_shared/scripts/board.sh); else the
//                        board in the MCP URL (/api/mcp/<slug>)
//   CLAUDE_PROJECT_DIR   the repo (default: the current directory)
//   CLAUDE_CODE_SESSION_ID  set by Claude Code for the commands it runs; it
//                        names the session's transcript in the person's
//                        config folder, whose first record says where the
//                        session was started. A config entry is taken as the
//                        session's only when it is filed under that folder.
//   LOGBOOK_HARNESS_DEBUG=1  say on stderr why nothing was printed
//
// The cache is ~/.logbook/harness/<server host>/<board>/. It holds the files
// and their ETags, never the key. The key is never written to stdout or
// stderr: no message here carries it, nor any error text that could. A key
// goes only to the person's own Logbook server, never one a repo file names
// (see resolveServer). This file only does the I/O (the key, the board and
// the fetch are harness-io.mjs's, shared with harness-export.mjs); every
// decision is in harness-rules.mjs.

import { closeSync, constants, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  TOTAL_BUDGET_MS,
  cachePath,
  conditionalHeader,
  decide,
  exportedAgentFile,
  exportedCoreNote,
  harnessUrl,
  mismatchNote,
  parseCache,
  parseTarget,
  resolveBoard,
  resolveServer,
} from "./harness-rules.mjs";
import { fetchFile, readBoard, readMcpConfig } from "./harness-io.mjs";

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

/** How much of an agent file is read: enough for the notice at its top and an `@AGENTS.md` line further down. */
const HEAD_BYTES = 64 * 1024;

/**
 * The first HEAD_BYTES of `dir/name` as text, or null. Only a regular file
 * (a link to one is followed) is opened, without blocking, so a FIFO or a
 * folder by that name can't hold the session up.
 */
function readHead(dir, name) {
  let fd = null;
  try {
    const path = join(dir, name);
    if (!statSync(path).isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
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

async function main(argv) {
  const target = parseTarget(argv[0]);
  if (!target) {
    process.stderr.write("usage: node harness-load.mjs core | <stage key>   (plan, build, design, review)\n");
    return;
  }
  const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

  const envKey = process.env.LOGBOOK_API_KEY || "";

  // Where, with which key. Reading the config is a file read: no command
  // runs, so nothing can print the key.
  const mcp = readMcpConfig(dir);
  const server = resolveServer({ envKey, mcp });
  if (mcp.via && mcp.via !== "folder") say(`the logbook entry is the one filed under ${mcp.via === "session" ? "the folder this session was started in" : "the worktree's main checkout"}`);
  if (server.skip) {
    say(`nothing to load (${server.skip})`);
    return;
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

  // The session's CLAUDE.md already holds this board's core (an export): don't load it twice.
  if (target.kind === "core") {
    const exported = exportedAgentFile({ "CLAUDE.md": readHead(dir, "CLAUDE.md"), "AGENTS.md": readHead(dir, "AGENTS.md") }, where.board);
    if (exported) {
      say(`the core is not fetched: ${exported.name} is an export of this board's harness`);
      process.stdout.write(exportedCoreNote(exported));
      return;
    }
  }

  const file = join(homedir(), ...cachePath(where.origin, where.board, target));
  const cache = readCache(file);
  const response = await fetchFile(harnessUrl(where.origin, where.board, target), where.key, conditionalHeader(cache));
  if (response.failure || response.status !== 200) say(`fetch: ${response.failure ? response.failure.kind : `HTTP ${response.status}`}`);

  const out = decide({ target, cache, response, now: new Date().toISOString() });
  if (out.remove) rmSync(file, { force: true });
  if (out.write) writeCache(file, out.write);
  if (out.print) process.stdout.write(out.print.endsWith("\n") ? out.print : `${out.print}\n`);
  else say("no harness to print");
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
