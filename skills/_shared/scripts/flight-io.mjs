// What the delivery and reporting hooks (deliver-rules.mjs, report-rules.mjs)
// ask of Logbook, and of `gh`. No dependencies. Every decision is in the rules
// files; this only sends and reads.
//
// The key and the server come from the person alone, as the harness loader
// finds them (harness-io.mjs readMcpConfig, harness-rules.mjs resolveServer):
// LOGBOOK_API_KEY, or the `logbook` MCP entry in their own Claude Code config.
// With neither, nothing is asked and nothing is sent: these hooks never go
// through the `logbook` command line. A request carrying the key follows a
// redirect only to the same host, and no error text is ever passed on (it
// could quote a header).

import { execFile } from "node:child_process";
import { BOARD_SH, readMcpConfig, run, topServer } from "../../harness/scripts/harness-io.mjs";
import { MAX_REDIRECTS, boardFromMcpUrl, parseBoardSh, resolveBoard, resolveServer, sameLogbookHost } from "../../harness/scripts/harness-rules.mjs";
import { rpcResult } from "./session-status.mjs";

/** The person's Logbook for `dir`: { key, origin, boardUrl }, or null. */
export function serverFor(dir, env = process.env) {
  const mcp = readMcpConfig(dir);
  const server = resolveServer({ envKey: env.LOGBOOK_API_KEY || "", mcp });
  return server.skip ? topServer(mcp) : server;
}

/** The board a folder names (LOGBOOK_BOARD, its .logbook/logbook.json, the MCP URL), or null. */
export async function boardOf(dir, server, ms) {
  const bs = parseBoardSh((await run("sh", [BOARD_SH, "--dir", dir, "--server", server.origin], ms)) || "");
  return resolveBoard({ bs, boardUrl: server.boardUrl }).board ?? null;
}

export const boardOfUrl = (server) => (server.boardUrl ? boardFromMcpUrl(server.boardUrl) : null);

/** A failure's kind, from an error: never its message. */
const failure = (err) => ({ failure: err && (err.name === "TimeoutError" || err.name === "AbortError") ? "timeout" : "network" });

/** A request with the key, following a redirect only to the same host. { status, body } or { failure }. */
async function send(url, server, { method = "GET", body, accept = "application/json", signal }) {
  const headers = { Authorization: `Bearer ${server.key}`, Accept: accept, ...(body ? { "Content-Type": "application/json" } : {}) };
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, { method, headers, body, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get("location");
        await res.body?.cancel();
        // A POST is never sent on: a 307 to another path is not followed either.
        if (method !== "GET" || !to || hop >= MAX_REDIRECTS || !sameLogbookHost(at, to)) return { failure: "redirect" };
        at = new URL(to, at).href;
        continue;
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        return { status: res.status };
      }
      return { status: 200, body: await res.text() };
    }
  } catch (err) {
    return failure(err);
  }
}

/**
 * The between-turns read for one board: { body } (the answer's text) or
 * { failure: "timeout" | "network" | "gone" | "refused" | "redirect" }.
 * `gone`: 404, a server without the read or a board the key can't reach.
 */
export async function pending(server, board, session, signal) {
  const url = new URL(`/api/messages/${encodeURIComponent(board)}/pending`, server.origin);
  url.searchParams.set("session", session);
  const r = await send(url.href, server, { signal });
  if (r.failure) return r;
  if (r.status === 200) return { body: r.body };
  return { failure: r.status === 404 ? "gone" : r.status === 401 || r.status === 402 || r.status === 403 ? "refused" : "network" };
}

/** One JSON-RPC call to the board's MCP endpoint: its result, or null. */
export async function rpc(server, board, method, params, ms) {
  const r = await send(new URL(`/api/mcp/${encodeURIComponent(board)}`, server.origin).href, server, {
    method: "POST",
    accept: "application/json, text/event-stream",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(ms),
  });
  return r.status === 200 ? rpcResult(r.body) : null;
}

/** A tool's result, or null; a result Logbook flagged as an error is null too. */
/**
 * A tool's answer, or null when it failed or refused: isError, { error,
 * message } in its first block, or a first block in prose that starts
 * "Error:" (how send_message and a failed run write refuse).
 */
export async function callTool(server, board, name, args, ms) {
  const result = await rpc(server, board, "tools/call", { name, arguments: args }, ms);
  if (!result || result.isError) return null;
  const first = typeof result.content?.[0]?.text === "string" ? result.content[0].text : "";
  if (/^\s*Error:/.test(first)) return null;
  try {
    const v = JSON.parse(first);
    if (v && typeof v === "object" && typeof v.error === "string") return null;
  } catch {}
  return result;
}

/** One field GitHub has for a pull request (`baseRefName`, `state`), asked of the person's own `gh`; null on anything else. */
export function ghField(url, field, ms) {
  return new Promise((resolve) => {
    try {
      execFile("gh", ["pr", "view", url, "--json", field], { timeout: ms, maxBuffer: 1 << 16, encoding: "utf8" }, (err, stdout) => {
        try {
          const v = err ? null : JSON.parse(stdout)[field];
          resolve(typeof v === "string" ? v : null);
        } catch {
          resolve(null);
        }
      });
    } catch {
      resolve(null);
    }
  });
}
