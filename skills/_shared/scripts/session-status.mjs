// Which of a session's logs are closed: one question to Logbook for each board,
// with the person's own key, sent only to the person's own Logbook server, or,
// with no key, through their `logbook` command line; where that has no answer,
// with the entry filed under the repository's top folder (the rules in
// skills/harness/scripts/harness-io.mjs). It reads and changes nothing.
//
// The question is quiet (`quiet: true`, report-rules.mjs QUIET): nobody reads
// its answer but this, so no waiting message may ride it and be counted as
// delivered. A Logbook that doesn't know the argument ignores it and may still
// put messages in front of the answer; they are set aside, unread
// (session-rules.mjs replyObject).

import { askCli, cliFor, readMcpConfig, topServer } from "../../harness/scripts/harness-io.mjs";
import { resolveServer } from "../../harness/scripts/harness-rules.mjs";
import { replyObject } from "./session-rules.mjs";

/** For one board's question. Nobody waits for it. */
const TIMEOUT_MS = 8_000;
/** The most logs one question names (pull_items takes 50). */
const REFS_MAX = 40;

/** The JSON-RPC answer in a reply, sent as JSON or as an event stream; null when there is none. */
export function rpcResult(text) {
  const parts = /^\s*\{/.test(text) ? [text] : text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
  for (const p of parts) {
    try {
      const v = JSON.parse(p);
      if (v && typeof v === "object" && v.result) return v.result;
    } catch {}
  }
  return null;
}

/** pull_items' reply as [[ref, closed]]: a log done, or archived, is closed. */
export function closedIn(result) {
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    const v = replyObject(block?.text);
    if (v && Array.isArray(v.items)) return v.items.filter((i) => i && typeof i.ref === "string" && typeof i.status === "string").map((i) => [i.ref, i.status === "done" || i.archived === true]);
  }
  return [];
}

/** pull_items' result through the command line, or null: not signed in, or not an answer. */
async function askShell(cli, asked) {
  try {
    return JSON.parse(await askCli(cli, ["call", "pull_items", JSON.stringify(asked), "--json"], TIMEOUT_MS));
  } catch {
    return null;
  }
}

/** pull_items' result with the key, or null. */
async function askServer(server, asked) {
  const res = await fetch(new URL("/api/mcp", server.origin), {
    method: "POST",
    headers: { Authorization: `Bearer ${server.key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pull_items", arguments: asked } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error", // never carry the key anywhere else
  });
  if (res.status === 200) return rpcResult(await res.text());
  await res.body?.cancel();
  return null;
}

/**
 * `logs` ([{ ref, on }], `on` the board) as a map of `board/ref` to whether it
 * is closed. One Logbook didn't answer for is left out.
 */
export async function statuses(logs, dir) {
  const known = new Map();
  const mcp = readMcpConfig(dir);
  const found = resolveServer({ envKey: process.env.LOGBOOK_API_KEY || "", mcp });
  const cli = found.skip === "no-key" ? await cliFor(dir, mcp) : null;
  const server = found.skip ? topServer(mcp) : found;
  if (!server && !cli) return known;
  await Promise.all(
    [...new Set(logs.map((l) => l.on).filter(Boolean))].map(async (board) => {
      const refs = [...new Set(logs.filter((l) => l.on === board).map((l) => l.ref))].slice(-REFS_MAX);
      const asked = { queries: refs, board, notes_limit: 1, quiet: true };
      try {
        const result = (cli && (await askShell(cli, asked))) || (server && (await askServer(server, asked)));
        for (const [ref, closed] of closedIn(result)) if (refs.includes(ref)) known.set(`${board}/${ref}`, closed);
      } catch {}
    }),
  );
  return known;
}
