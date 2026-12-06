#!/usr/bin/env node
// Loads a board's harness into a session. No dependencies.
//
//   node harness-load.mjs core            the always-on core (the SessionStart hook)
//   node harness-load.mjs <stage key>     one stage: plan, build, design, review,
//                                         or a custom stage's key
//
// Prints the file as markdown; the cached copy marked stale when Logbook can't
// be reached; one "Harness unavailable" line when it can't and there is no
// cached copy; or nothing when there is no harness to load (the board's
// harness is empty, or no board or no key can be found). Always exits 0, and
// never takes longer than TOTAL_BUDGET_MS: a session must start whatever
// happens here.
//
// Inputs:
//   LOGBOOK_API_KEY      the key to send, to LOGBOOK_URL, else the server of
//                        the person's own `logbook` MCP entry, else the
//                        hosted Logbook; otherwise the bearer header of the
//                        `logbook` MCP server, read from Claude Code's config
//                        files by this script (local scope in
//                        $CLAUDE_CONFIG_DIR/.claude.json or ~/.claude.json,
//                        then the repo's .mcp.json only if approved there,
//                        then user scope)
//   LOGBOOK_URL          the Logbook server for LOGBOOK_API_KEY
//   LOGBOOK_BOARD        and .logbook/logbook.json, through the shared board
//                        resolver (skills/_shared/scripts/board.sh); else the
//                        board in the MCP URL (/api/mcp/<slug>)
//   CLAUDE_PROJECT_DIR   the repo (default: the current directory)
//   LOGBOOK_HARNESS_DEBUG=1  say on stderr why nothing was printed
//
// The cache is ~/.logbook/harness/<server host>/<board>/. It holds the files
// and their ETags, never the key. The key is never written to stdout or
// stderr: no message here carries it, nor any error text that could. A key
// goes only to a server the person chose, never one a repo file names (see
// resolveServer). This file only does the I/O; every decision is in
// harness-rules.mjs.

import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  TOTAL_BUDGET_MS,
  cachePath,
  conditionalHeader,
  decide,
  harnessUrl,
  parseBoardSh,
  parseCache,
  mcpFromConfig,
  parseTarget,
  resolveBoard,
  resolveServer,
  sameLogbookHost,
} from "./harness-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOARD_SH = join(HERE, "..", "..", "_shared", "scripts", "board.sh");
const debug = process.env.LOGBOOK_HARNESS_DEBUG === "1";
const say = (msg) => {
  if (debug) process.stderr.write(`harness-load: ${msg}\n`);
};

/** Run a command; its stdout, or null on any failure or after `ms`. */
function run(cmd, args, ms, opts = {}) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: ms, maxBuffer: 1 << 20, encoding: "utf8", ...opts }, (err, stdout) => {
        resolve(err && !stdout ? null : stdout);
      });
    } catch {
      resolve(null);
    }
  });
}

const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/**
 * The `logbook` MCP server's URL and key from Claude Code's config files,
 * read here and never echoed. CLAUDE_CONFIG_DIR moves the global file, as it
 * does for Claude Code.
 */
function readMcpConfig(dir) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || homedir();
  const settingsDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const dirs = [dir];
  try {
    const real = realpathSync(dir);
    if (real !== dir) dirs.push(real);
  } catch {}
  return mcpFromConfig({
    claudeJson: readText(join(configDir, ".claude.json")),
    mcpJson: readText(join(dir, ".mcp.json")),
    userSettings: readText(join(settingsDir, "settings.json")),
    projectDirs: dirs,
    env: process.env,
  });
}

async function readBoard(dir, serverUrl) {
  const args = [BOARD_SH, "--dir", dir];
  if (serverUrl) args.push("--server", serverUrl);
  return parseBoardSh((await run("sh", args, 2_000)) || "");
}

/** GET with the key, following a redirect only to the same host. */
async function fetchFile(url, key, etag) {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const headers = { Authorization: `Bearer ${key}`, Accept: "text/markdown" };
  if (etag) headers["If-None-Match"] = etag;
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, { headers, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const to = res.headers.get("location");
        await res.body?.cancel();
        if (!to || hop >= MAX_REDIRECTS || !sameLogbookHost(at, to)) return { failure: { kind: "redirect" } };
        at = new URL(to, at).href;
        continue;
      }
      const body = res.status === 200 ? await res.text() : null;
      if (res.status !== 200) await res.body?.cancel();
      return { status: res.status, etag: res.headers.get("etag"), body };
    }
  } catch (err) {
    // Only the error's name: a message could quote the request's headers.
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { failure: { kind: timeout ? "timeout" : "network" } };
  }
}

function readCache(file) {
  try {
    return parseCache(readFileSync(file, "utf8"));
  } catch {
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
  const server = resolveServer({ envKey, envUrl: process.env.LOGBOOK_URL || "", mcp });
  if (server.skip) {
    say(`nothing to load (${server.skip})`);
    return;
  }
  // board.sh checks a repo file's server against the one the key goes to.
  const board = resolveBoard({ bs: await readBoard(dir, server.origin), boardUrl: server.boardUrl });
  if (!board) {
    say("nothing to load (no-board)");
    return;
  }
  const where = { ...server, board };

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
