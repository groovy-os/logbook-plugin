#!/usr/bin/env node
// Loads a board's harness into a session. No dependencies.
//
//   node harness-load.mjs core            the always-on core (the SessionStart hook)
//   node harness-load.mjs <stage key>     one stage: plan, build, design, review,
//                                         or a custom stage's key
//
// Prints the file as markdown, or nothing: when the board has no harness, no
// board or no key can be found, or Logbook can't be reached and there is no
// cached copy. Always exits 0, and never takes longer than TOTAL_BUDGET_MS: a
// session must start whatever happens here.
//
// Inputs:
//   LOGBOOK_API_KEY      the key to send; otherwise the bearer header of the
//                        `logbook` server from `claude mcp get logbook`
//   LOGBOOK_BOARD        and .logbook/logbook.json, through the shared board
//                        resolver (skills/_shared/scripts/board.sh); else the
//                        board in the MCP URL (/api/mcp/<slug>)
//   CLAUDE_PROJECT_DIR   the repo (default: the current directory)
//   LOGBOOK_HARNESS_DEBUG=1  say on stderr why nothing was printed
//
// The cache is ~/.logbook/harness/<server host>/<board>/. It holds the files
// and their ETags, never the key. This file only does the I/O; every decision
// is in harness-rules.mjs.

import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  MCP_NAME,
  MCP_TIMEOUT_MS,
  TOTAL_BUDGET_MS,
  cachePath,
  conditionalHeader,
  decide,
  harnessUrl,
  parseBoardSh,
  parseCache,
  parseMcpGet,
  parseTarget,
  resolveTarget,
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

/** `claude mcp get logbook`, parsed. It prints the key: the text never leaves this process. */
async function readMcp() {
  const text = await run("claude", ["mcp", "get", MCP_NAME], MCP_TIMEOUT_MS);
  return parseMcpGet(text || "");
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

  // Where, with which key. `claude mcp get` is slow (it checks the server), so
  // it is read only when LOGBOOK_API_KEY and the repo can't settle it alone.
  let mcp = envKey ? null : await readMcp();
  let bs = await readBoard(dir, mcp && mcp.url);
  let where = resolveTarget({ envKey, mcp, bs });
  if (where.needMcp) {
    mcp = await readMcp();
    if (mcp.url) bs = await readBoard(dir, mcp.url);
    where = resolveTarget({ envKey, mcp, bs });
  }
  if (where.skip || where.needMcp) {
    say(`nothing to load (${where.skip || "no-key"})`);
    return;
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
  .catch((err) => say(`failed: ${err && err.message}`))
  // Let stdout drain first (a pipe is asynchronous on macOS), then stop:
  // an idle keep-alive socket must not hold the session up.
  .finally(() => process.stdout.write("", () => process.exit(0)));
