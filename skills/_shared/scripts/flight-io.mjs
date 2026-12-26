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
import { lstatSync, realpathSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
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
 * Asked with `confirm=1`: a Logbook that takes it holds what it hands over
 * until `confirm` below says it was shown; an older one ignores it. `hints`
 * ({ branch, worktree, machine }, deliver-rules.mjs readerHints) say which of
 * the agents with this session id asks; an older Logbook ignores them too.
 */
export async function pending(server, board, session, signal, hints = {}) {
  const url = new URL(`/api/messages/${encodeURIComponent(board)}/pending`, server.origin);
  url.searchParams.set("session", session);
  url.searchParams.set("confirm", "1");
  for (const [key, v] of Object.entries(hints)) url.searchParams.set(key, v);
  const r = await send(url.href, server, { signal });
  if (r.failure) return r;
  if (r.status === 200) return { body: r.body };
  return { failure: r.status === 404 ? "gone" : r.status === 401 || r.status === 402 || r.status === 403 ? "refused" : "network" };
}

/**
 * Confirm that the messages `ids` (1 to 20) of the read were put in front of
 * the agent: true when Logbook took it. Asked once: whatever goes wrong, the
 * messages are offered again later, and that read confirms them. `hints`:
 * the read's own, so the copy confirmed is the one it handed this agent (an
 * older Logbook takes the body and ignores them).
 */
export async function confirm(server, board, session, ids, signal, hints = {}) {
  const url = new URL(`/api/messages/${encodeURIComponent(board)}/pending/confirm`, server.origin);
  const r = await send(url.href, server, { method: "POST", body: JSON.stringify({ ...hints, session, ids }), signal });
  return r.status === 200;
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

/** git's answer in `dir`, as text, or null. Never takes a lock: `status` may not refresh the index. */
function git(dir, args, ms) {
  return new Promise((done) => {
    try {
      execFile("git", ["-C", dir, ...args], { timeout: ms, maxBuffer: 8 << 20, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } }, (err, stdout) => done(err ? null : stdout));
    } catch {
      done(null);
    }
  });
}

/**
 * The top folder and branch of the checkout `dir` is in, as one line each
 * (`HEAD` when detached), or null: not in a repository, no commit yet, or git
 * didn't answer in `ms`. One cheap call, that reads no file of the work.
 */
export const gitWhere = (dir, ms) => git(dir, ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], ms);

/** The machine's host name, as `hostname` prints it, or null. */
export function hostName() {
  try {
    return hostname();
  } catch {
    return null;
  }
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The git worktree `dir` is in: { top, head, linked }, or null. `head` is the
 * commit checked out (null before the first); `linked` whether it is a linked
 * worktree (`git worktree add`) rather than a repository's main checkout.
 */
export async function gitTree(dir, ms) {
  const out = await git(dir, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], ms);
  const [top, gitDir, common] = (out ?? "").split("\n");
  if (!top || !gitDir || !common) return null;
  const head = ((await git(top, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], ms)) ?? "").trim() || null;
  return { top, head, linked: real(gitDir) !== real(resolve(dir, common)) };
}

/** What a file is now, as a baseline keeps it: its modification time and size, or "gone". */
function stamp(path) {
  try {
    const s = lstatSync(path);
    return `${Math.floor(s.mtimeMs)}:${s.size}`;
  } catch {
    return "gone";
  }
}

/**
 * What git says changed in the worktree at `top`: { committed, dirty }, or null.
 * `committed`: the paths of the commits after `base` on the branch (first
 * parent, no merges; every commit when `base` is null) that no other branch,
 * local or remote, holds. A rebase or a reset onto a base branch that moved
 * puts other people's commits after `base`; they are on that branch, so they
 * are left out. The branch's own copies on a remote (`origin/<branch>`, once
 * it is pushed) still count as its own. `dirty`: [[path, stamp]] of what is
 * changed and not committed, untracked files included, ignored ones not.
 * Paths only: no file is read.
 */
export async function gitChanges(top, base, ms) {
  const status = await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], ms);
  if (status === null) return null;
  const dirty = [];
  for (const entry of status.split("\0")) {
    if (entry.length < 4 || entry.startsWith("!!")) continue;
    const path = entry.slice(3);
    dirty.push([path, stamp(join(top, path))]);
  }
  let committed = [];
  if (base !== undefined) {
    const range = base ? [`${base}..HEAD`] : ["HEAD"];
    const branch = ((await git(top, ["symbolic-ref", "-q", "--short", "HEAD"], ms)) ?? "").trim();
    const own = branch ? [`--exclude=${branch}`, "--branches", `--exclude=*/${branch}`, "--remotes"] : ["--branches", "--remotes"];
    const log = await git(top, ["log", "--first-parent", "--no-merges", "--format=", "--name-only", "-z", ...range, "--not", ...own, "--"], ms);
    committed = log ? [...new Set(log.split(/[\0\n]/).filter(Boolean))] : [];
  }
  return { committed, dirty };
}
