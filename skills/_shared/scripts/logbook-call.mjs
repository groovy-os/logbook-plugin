// How a script asks Logbook: the key or command line it goes through, one call and
// what came of it, and the reads that take more than one. No dependencies.
//
// The key is found as the harness loader finds it, goes only to the person's own
// Logbook server, and is never printed. With no key it asks the `logbook` command
// line, for the server the person or the repository named.
//
// Used by a project's planning (ideate's project-plan.mjs) and its driver
// (project's project.mjs).

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { findCli, readBoard, readMcpConfig, run, sessionServer, topServer } from "../../harness/scripts/harness-io.mjs";
import { DEFAULT_ORIGIN, originOf, ownServer, resolveBoard, resolveServer, sameLogbookHost } from "../../harness/scripts/harness-rules.mjs";
import { replyParts } from "./session-rules.mjs";
import { rpcResult } from "./session-status.mjs";
import { cleanLine, digest } from "./text.mjs";

/** For one call. A plan can be a megabyte. */
const TIMEOUT_MS = 60_000;
const BUSY_TRIES = 3;
const READ_TRIES = 3;

export const home = () => process.env.HOME || homedir();

/** It can't run here at all. */
export class CannotRun extends Error {}
/** Logbook answered, and said no. */
export class Refused extends Error {
  constructor(code, message, more = {}) {
    super(message);
    this.code = code;
    this.more = more;
  }
}
/** Nothing came back from it, so nobody knows whether Logbook did it. */
export class NoAnswer extends Error {}
/** The person decides before this goes on. `sentence` is for them. */
export class Stop extends Error {
  constructor(code, sentence) {
    super(sentence);
    this.code = code;
  }
}

const hosted = (origin) => (sameLogbookHost(DEFAULT_ORIGIN, origin) ? DEFAULT_ORIGIN : origin); // as the command line records it
export const sameServer = (a, b) => sameLogbookHost(a, b) && sameLogbookHost(b, a);

/**
 * How to reach Logbook, and which board: { server, board, ask(name, args) → text
 * blocks }. A key this session has goes first, to the server it was filed with;
 * then the `logbook` command line. `to`, when the work began on one server already:
 * it goes to that one or nowhere, and `other(server)` is the error for this session's.
 */
export async function connect(board, { to = null, other } = {}) {
  const dir = process.cwd();
  const mcp = readMcpConfig(dir);
  const found = resolveServer({ envKey: process.env.LOGBOOK_API_KEY || "", mcp });
  const server = found.skip ? sessionServer(mcp) || topServer(mcp) : found;
  const cli = !server && found.skip === "no-key" ? await commandLine(dir, mcp) : null;
  if (!cli && !server) {
    throw new Stop("no-key", "I can't reach Logbook from here: this session has no key of its own that a script may use. Run `logbook login` in a terminal (or add the Logbook server with your key), then go on. Nothing went to Logbook.");
  }
  if (cli) cli.server ??= to ?? (await signedInTo(cli));
  const conn = { server: hosted(cli?.server ?? server.origin), messages: [], ask: cli ? overCli(cli) : overHttp(server) };
  if (to && !sameServer(to, conn.server)) throw other(conn.server);
  const { board: own } = resolveBoard({ bs: await readBoard(dir, conn.server), boardUrl: server?.boardUrl ?? ownUrl(mcp) });
  conn.me = await whoami(conn);
  conn.board = board ?? own ?? conn.me.board;
  if (!conn.board) throw new CannotRun("no board: name it with --board <slug>");
  return conn;
}

const ownUrl = (mcp) => (mcp.local || mcp.user)?.url ?? null;

/**
 * The person's `logbook` command line, as { program, server }, or null when they
 * have none. `server` is the one named for this session, which it then asks or
 * nothing: their own entry's, else the one the repository's file names beside
 * its board; null when none is, and then it is the one they signed in to.
 */
async function commandLine(dir, mcp) {
  const program = findCli(dir);
  if (!program) return null;
  if (ownServer(mcp)) return { program, server: hosted(ownServer(mcp)) };
  const bs = await readBoard(dir, null);
  if (bs.source === "file" || bs.reason === "bad-server") {
    const server = originOf(bs.file_server);
    if (!server) throw new CannotRun("the server in .logbook/logbook.json is not an address, so which Logbook is meant is not known; correct it there, or add the Logbook server to Claude Code");
    return { program, server: hosted(server) };
  }
  return { program, server: null };
}

/** The server the command line is signed in to, in its own words. */
async function signedInTo({ program }) {
  const said = await run(program, ["whoami"], TIMEOUT_MS, { cwd: home() });
  const server = originOf(/https?:\/\/[^\s"'<>)]+/.exec(said ?? "")?.[0]);
  if (!server) throw new Stop("no-key", "The `logbook` command line doesn't say which Logbook it is signed in to. Run `logbook login` in a terminal (or add the Logbook server with your key), then go on. Nothing went to Logbook.");
  return server;
}

const overHttp = (server) => async (name, args, board) => {
  let res;
  try {
    res = await fetch(new URL("/api/mcp", server.origin), {
      method: "POST",
      headers: { Authorization: `Bearer ${server.key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(board && { "X-Logbook-Board": board }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error", // never carry the key anywhere else
    });
    const text = await res.text();
    // A server that breaks off (5xx) has not answered: it may have done the work before, and what speaks may not even be Logbook.
    if (res.status >= 500) throw new NoAnswer(`only an error came back, ${res.status}${reasonIn(text) && `: ${reasonIn(text)}`}`);
    if (res.status !== 200) throw new Refused([401, 403].includes(res.status) ? "no-access" : "refused", reasonIn(text) || `an error without a reason (${res.status})`);
    const result = rpcResult(text) ?? rpcRefusal(text);
    if (!result) throw new NoAnswer("Logbook's answer could not be read");
    return result;
  } catch (e) {
    if (e instanceof Refused || e instanceof NoAnswer) throw e;
    throw new NoAnswer(e?.name === "TimeoutError" ? `Logbook did not answer within ${TIMEOUT_MS / 1000} seconds` : "Logbook could not be reached");
  }
};

/** Logbook's own words in an answer that isn't a tool's: JSON or plain text, never a page of HTML. */
function reasonIn(text) {
  try {
    const v = JSON.parse(text);
    return cleanLine(v.message ?? v.error?.message ?? v.error).slice(0, 500);
  } catch {
    return /^\s*</.test(text) ? "" : cleanLine(text).slice(0, 500);
  }
}

/** A call refused before any tool was asked, in the form of a tool's own refusal. */
const refusedWith = (text) => ({ isError: true, content: [{ type: "text", text }] });
function rpcRefusal(text) {
  try {
    const { error } = JSON.parse(text.replace(/^[^{]*/, ""));
    return error?.message ? refusedWith(error.message) : null;
  } catch {
    return null;
  }
}

/**
 * The arguments go in on stdin: a plan is longer than a command line may be. It
 * ends with 1 when it or Logbook refused, 2 when nobody is signed in, and anything
 * else when it doesn't know.
 */
const overCli = (cli) => (name, args, board = args.board) =>
  new Promise((resolve, reject) => {
    const p = spawn(cli.program, ["call", name, "-", "--json", ...(board ? ["--board", board] : []), ...(cli.server ? ["--server", cli.server] : [])], { cwd: home(), timeout: TIMEOUT_MS });
    let out = "";
    let err = "";
    p.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    p.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    p.stdin.on("error", () => {});
    p.on("error", () => reject(new NoAnswer("the logbook command line could not be started")));
    p.on("close", (code) => {
      try {
        const v = JSON.parse(out);
        if (Array.isArray(v?.content)) return resolve(v);
      } catch {}
      const why = cleanLine(err.replace(/^warning: .*$/gm, "")).slice(0, 300);
      if (why && code === 1) return resolve(refusedWith(why));
      reject(why && code === 2 ? new Refused("no-access", why) : new NoAnswer(why || "the logbook command line gave no answer"));
    });
    p.stdin.end(JSON.stringify(args));
  });

/** The tools that have a sentence for an empty list, and the list it stands for. */
const NOTHING_YET = { list_labels: [] };
/** The tools that say in a sentence that it is done; a refusal of theirs begins with `Error: ` or names what isn't there. */
const DONE_SAID = { update_item: /^Updated LOG-/, send_message: /^(Already posted|Posted) in / };
/** How a Logbook speaks of a tool it doesn't have; the second when the call names a board, which every tool asked here with one takes. */
const NO_TOOL = /Tool \S+ not found|^Error: \S+ doesn't take `board`/;

/**
 * One tool call. This is the one place that tells apart what comes of it, for every
 * tool: data; a sentence that says it is done ({ said }) or that there is nothing yet; a refusal in Logbook's own
 * words, as JSON or as a sentence (Refused); or nothing at all (NoAnswer, thrown by
 * `ask`), and only then is it open whether Logbook did it. Messages waiting for the
 * person come in front of an answer and are kept, to be shown.
 */
export async function call(conn, name, args) {
  // send_message has a `board` of another meaning, so there the board goes beside the call
  const board = name === "send_message" ? conn.board : undefined;
  for (let i = 1; ; i++) {
    const result = await conn.ask(name, args, board);
    const { messages, answer } = replyParts(result.content?.[0]?.text ?? "");
    if (messages) conn.messages.push(messages);
    let v = null;
    try {
      v = JSON.parse(answer);
    } catch {}
    if (v === null || typeof v !== "object") {
      const said = cleanLine(answer).slice(0, 500);
      if (!said) throw new NoAnswer("its answer was empty");
      if (NO_TOOL.test(said)) throw new Refused("no-tool", "this Logbook has no projects yet");
      if (!result.isError && DONE_SAID[name]?.test(said)) return { said };
      if (name in NOTHING_YET && !result.isError && !said.startsWith("Error: ")) return NOTHING_YET[name];
      throw new Refused("error", said.replace(/^Error: /, ""));
    }
    if (typeof v.error !== "string") return v;
    if (v.error === "busy" && i < BUSY_TRIES) {
      await new Promise((r) => setTimeout(r, Math.min(Number(v.retry_after_seconds) || 1, 10) * 1000));
      continue;
    }
    throw new Refused(v.error, cleanLine(v.message), v);
  }
}

async function whoami(conn) {
  const v = await call(conn, "whoami", {});
  return { name: v.name || "you", named: Boolean(v.name), email: v.email ?? null, id: digest(`ideate:${v.email || v.name}`).slice(0, 16), board: v.project?.slug ?? null };
}

export const readProject = (conn, ref) => call(conn, "get_project", { board: conn.board, project: ref });
export const readSpec = async (conn, ref, name) => (await call(conn, "get_project", { board: conn.board, project: ref, spec: name })).spec;

/** Every epic and log in the project, finished and archived ones too. One that leaves between two pages shifts the rest, and a log that is skipped would be told as gone: so each page begins with the last row of the one before, or all of it is read again. */
export async function readLogs(conn, ref) {
  for (let i = 1; i <= READ_TRIES; i++) {
    const rows = new Map();
    for (let offset = 0, last = null; ; ) {
      const { items, returned, total } = await call(conn, "list_backlog", { board: conn.board, project: ref, include_done: true, include_archived: true, limit: 200, offset });
      if (last && items[0]?.ref !== last) break;
      for (const r of items) rows.set(r.ref, r);
      if (offset + returned >= total) return [...rows.values()];
      if (returned < 2) break; // it would ask for the same page for ever
      last = items.at(-1).ref;
      offset += returned - 1;
    }
  }
  throw new Stop("logs-moving", `The list of logs in ${ref} changed each time I read it, so I stopped there. Nothing that was planned is lost.`);
}

/**
 * What stands in the project's conversation after `after`, a cursor it gave before,
 * oldest first; without one, or with one that isn't this Logbook's (sooner twice than
 * not at all), its newest page. { posts, cursor, older }; `older`, where the page
 * before the first one shown begins. Null where this Logbook has no conversations.
 */
export async function readPosts(conn, ref, after) {
  const ask = (more) => call(conn, "read_project_channel", { board: conn.board, project: ref, ...more });
  try {
    let page = await ask(after && { after }).catch((e) => {
      if (!after || e.code !== "validation_failed") throw e;
      return ask((after = undefined));
    });
    const posts = after ? [...page.posts] : [...page.posts].reverse();
    for (let was = after; page.more && page.cursor && page.cursor !== was; posts.push(...page.posts)) page = await ask({ after: (was = page.cursor) });
    return { posts, cursor: page.cursor ?? null, older: page.older ?? null };
  } catch (e) {
    if (e instanceof Refused && e.code === "no-tool") return null;
    throw e;
  }
}
