// The harness scripts' shared I/O with Logbook: where the key and server come
// from, which board, and the GET that reads a harness file. No dependencies.
//
// Used by harness-load.mjs (a session's core or stage file) and
// harness-export.mjs (a snapshot written to repo files), so both read the
// harness the same way, with the same rules about the key:
//
//   - the key and the server come only from the person: LOGBOOK_API_KEY, or
//     the `logbook` MCP server in their own Claude Code config (local scope,
//     then user scope). A repo's .mcp.json is never read and nothing is
//     ${VAR}-expanded (see mcpFromConfig and resolveServer in
//     harness-rules.mjs);
//   - a repo file supplies only a board, through the shared board resolver;
//   - a request carrying the key follows a redirect only to the same host,
//     and no error text that could quote a header is ever passed on.
//
// Every request here is a GET. Every decision is in harness-rules.mjs.

import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FETCH_TIMEOUT_MS, MAX_REDIRECTS, mcpFromConfig, parseBoardSh, sameLogbookHost } from "./harness-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BOARD_SH = join(HERE, "..", "..", "_shared", "scripts", "board.sh");

/** Run a command; its stdout, or null on any failure or after `ms`. */
export function run(cmd, args, ms, opts = {}) {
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

export const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/**
 * The `logbook` MCP server's URL and key from the person's own Claude Code
 * config, read here and never echoed. CLAUDE_CONFIG_DIR moves the file, as it
 * does for Claude Code.
 */
export function readMcpConfig(dir) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || homedir();
  const dirs = [dir];
  try {
    const real = realpathSync(dir);
    if (real !== dir) dirs.push(real);
  } catch {}
  return mcpFromConfig({ claudeJson: readText(join(configDir, ".claude.json")), projectDirs: dirs });
}

/** The shared board resolver's answer for `dir`, checked against `serverUrl`. */
export async function readBoard(dir, serverUrl) {
  const args = [BOARD_SH, "--dir", dir];
  if (serverUrl) args.push("--server", serverUrl);
  return parseBoardSh((await run("sh", args, 2_000)) || "");
}

/**
 * GET with the key, following a redirect only to the same host. Returns
 * { status, etag, body, headers } (body only on a 200; headers lowercased),
 * or { failure: { kind: "timeout" | "network" | "redirect" } }.
 */
export async function fetchFile(url, key, etag, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const headers = { Authorization: `Bearer ${key}`, Accept: "text/markdown" };
  if (etag) headers["If-None-Match"] = etag;
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, { method: "GET", headers, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const to = res.headers.get("location");
        await res.body?.cancel();
        if (!to || hop >= MAX_REDIRECTS || !sameLogbookHost(at, to)) return { failure: { kind: "redirect" } };
        at = new URL(to, at).href;
        continue;
      }
      const body = res.status === 200 ? await res.text() : null;
      if (res.status !== 200) await res.body?.cancel();
      return { status: res.status, etag: res.headers.get("etag"), body, headers: Object.fromEntries(res.headers) };
    }
  } catch (err) {
    // Only the error's name: a message could quote the request's headers.
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { failure: { kind: timeout ? "timeout" : "network" } };
  }
}
