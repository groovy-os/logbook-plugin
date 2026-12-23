// The hooks for agents in flight, run by session-hook.mjs:
//
//   deliver   UserPromptSubmit, PostToolUse, Stop: put the session's waiting
//             warnings and notes in front of the agent (deliver-rules.mjs)
//   touched   PreToolUse on Edit, Write, MultiEdit, NotebookEdit: remember the
//             path inside its repository (report-rules.mjs)
//   reported  PostToolUse on Logbook claims and reports and on `gh pr`, and
//             Stop: remember claims, pull requests, base branches and
//             milestones, and start `flush` when something is due
//   flush     in a process of its own, that nobody waits for: send touches and
//             base branches with report_run, and post milestones as statuses
//
// Like the other hooks they exit 0 and say nothing when anything goes wrong,
// and send nothing where no Logbook key is found (flight-io.mjs).

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOARDS_MAX, FETCH_TIMEOUT_MS, READ_MAX, ackedIn, fetchDue, hookOutput, isSlug, messagesIn, readDelivery, retryAfter, shownEvents, toHold } from "./deliver-rules.mjs";
import { SEND_EVERY_MS, basesToAsk, capsDue, capsIn, editedPath, baseKey, checkKey, checksDue, flushDue, holds, isBranch, keptPath, milestoneKey, milestonesDue, postKey, readReports, reportsDue, reportsIn, statusText, touchesIn, withTouches } from "./report-rules.mjs";
import { mainCheckout } from "../../harness/scripts/harness-io.mjs";
import { claimsIn, sessionId } from "./session-rules.mjs";
import { loadSession, loadTimers, realPath, remember, repoOf, saveTimers, sessionFile } from "./session-store.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "session-hook.mjs");
/** How long one request of `flush` may take: nobody waits for it. */
const FLUSH_TIMEOUT_MS = 8_000;
/** How long the board's own file may take to read, when nothing else names a board. */
const BOARD_FILE_MS = 250;

const dirOf = (input) => process.env.CLAUDE_PROJECT_DIR || (input && typeof input.cwd === "string" && input.cwd) || process.cwd();
/** A subagent, as a digest of its id: "" for the session itself. */
const agentOf = (input) => (typeof input.agent_id === "string" && input.agent_id ? createHash("sha256").update(`logbook.agent\n${input.agent_id}`).digest("hex").slice(0, 12) : "");
/** The logs the session claimed (or joined to work on), still open. A Flight Deck start ref is not a claim. */
const openLogs = (state) => state.logs.filter((l) => !l.closed);

/** The session file's text, or "". */
const fileText = (session) => {
  try {
    return readFileSync(sessionFile(session), "utf8");
  } catch {
    return "";
  }
};

/** The boards the session has named: where it started, its logs', and one found before. */
function knownBoards(session, state) {
  const boards = [];
  const add = (b) => isSlug(b) && !boards.includes(b) && boards.push(b);
  add(process.env.LOGBOOK_BOARD);
  add(state.board);
  for (const l of [...state.logs].reverse()) add(l.board);
  for (const line of fileText(session).split("\n")) {
    if (!line.includes('"seen-board"')) continue;
    try {
      add(JSON.parse(line).board);
    } catch {}
  }
  return boards;
}

// ---------------------------------------------------------------------------
// deliver

/** The messages waiting on the session's boards: { messages, more, failure }. */
async function fetchPending(input, session, shown) {
  const none = { messages: [], more: false, failure: null };
  const { boardOf, boardOfUrl, pending, serverFor } = await import("./flight-io.mjs");
  const dir = dirOf(input);
  const server = serverFor(dir);
  if (!server) return none;
  const boards = knownBoards(session, loadSession(session));
  const fromUrl = boardOfUrl(server);
  if (fromUrl && !boards.includes(fromUrl)) boards.push(fromUrl);
  if (!boards.length) {
    const found = await boardOf(dir, server, BOARD_FILE_MS);
    if (!isSlug(found)) return none;
    remember(session, [{ kind: "seen-board", board: found }]);
    boards.push(found);
  }
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const answers = await Promise.all(boards.slice(0, BOARDS_MAX).map(async (board) => ({ board, r: await pending(server, board, session, signal) })));
  const messages = [];
  let more = false;
  for (const { board, r } of answers) {
    if (r.failure) continue;
    const got = messagesIn(r.body, board, shown);
    messages.push(...got);
    if (got.length >= READ_MAX) more = true;
  }
  const failed = answers.filter((a) => a.r.failure);
  return { messages, more, failure: failed.length === answers.length && failed.length ? failed[0].r.failure : null };
}

/** What to print for this event: "" almost always. */
export async function deliver(input, session) {
  // A subagent's hooks carry its parent's id: what it fetched would be the parent's.
  if (typeof input.agent_id === "string") return "";
  const event = input.hook_event_name;
  const acks = ackedIn(input);
  if (acks.length) remember(session, acks);
  const now = Date.now();
  const state = loadSession(session, undefined, readDelivery);
  let fresh = [];
  let more = false;
  if (fetchDue({ event, timers: loadTimers(session), now })) {
    // Marked before it is asked: a Logbook that can't be reached isn't asked at every tool call.
    saveTimers(session, { fetchedAt: now });
    const got = await fetchPending(input, session, state);
    if (got.failure) saveTimers(session, { retryAt: retryAfter(got.failure, now) });
    fresh = got.messages;
    more = got.more;
    if (fresh.length) remember(session, shownEvents(fresh));
  }
  let hold = toHold({ input, state, fresh });
  // Remembered first, and only then held: it can be missed, never held twice.
  if (hold.length && !remember(session, hold.map((id) => ({ kind: "held", id })))) hold = [];
  return hookOutput({ event, messages: fresh, more, hold });
}

// ---------------------------------------------------------------------------
// touched, reported

/** The logs a flush reports on: the session's open logs, and the ones its agents took. */
function flushLogs(state, reports) {
  const logs = openLogs(state);
  for (const key of reports.took.keys()) {
    const at = key.indexOf("/");
    const board = key.slice(0, at) || null;
    const ref = key.slice(at + 1);
    if (!logs.some((l) => l.ref === ref && (l.board ?? null) === board) && !state.isClosed(ref, board)) logs.push({ ref, board, closed: false });
  }
  return logs;
}

/** Start `flush`, in a process nobody waits for, when something may be due. `urgent`: a milestone, which waits for nothing. */
function startFlush(session, input, { urgent = false, stop = false } = {}) {
  const now = Date.now();
  const timers = loadTimers(session);
  const reports = loadSession(session, undefined, readReports);
  const logs = flushLogs(loadSession(session), reports);
  if (!urgent && !stop && now - (timers.flushAt ?? 0) < SEND_EVERY_MS) return;
  if (!flushDue({ logs, state: reports, timers, now, stop })) return;
  saveTimers(session, { flushAt: now });
  const env = { ...process.env, LOGBOOK_SESSION_ID: session, LOGBOOK_FLUSH_STOP: stop ? "1" : "", CLAUDE_PROJECT_DIR: dirOf(input) };
  // For tests only: the flush runs before the hook returns, so nothing is left writing.
  if (process.env.LOGBOOK_FLUSH_WAIT === "1") return void spawnSync(process.execPath, [HOOK, "flush"], { stdio: "ignore", env, timeout: 70_000 });
  spawn(process.execPath, [HOOK, "flush"], { detached: true, stdio: "ignore", env }).unref();
}

/** A repository as git keeps it: a linked worktree is its main checkout's. */
const repoId = (root) => realPath(mainCheckout(root) ?? root);

export function touched(input, session) {
  const file = editedPath(input);
  if (!file) return;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const abs = realPath(resolve(cwd, file));
  const root = repoOf(abs, { cwd });
  // Only the project's own repository: a file in another one is no part of this work.
  const project = repoOf(join(dirOf(input), "x"), { cwd });
  if (!root || !project || repoId(root) !== repoId(project)) return;
  const path = keptPath(relative(realPath(root), abs));
  if (!path) return;
  const agent = agentOf(input);
  const reports = loadSession(session, undefined, readReports);
  // Once a path for each claim of the agent's: a path changed again for another log is that log's too.
  const now = reports.current.get(agent) ?? null;
  if (!reports.touches.some((t) => t.path === path && t.agent === agent && t.logs === now)) remember(session, [{ kind: "touch", path, ...(agent ? { agent } : {}) }]);
  startFlush(session, input);
}

export function reported(input, session) {
  if (input.hook_event_name === "Stop") return startFlush(session, input, { stop: true });
  const reports = loadSession(session, undefined, readReports);
  const events = reportsIn({ input, claims: claimsIn(input), logs: flushLogs(loadSession(session), reports), state: reports, agent: agentOf(input) });
  // Each fact once: the file only grows with what is new.
  const fresh = events.filter((e) => {
    if (e.kind === "milestone") return !reports.milestones.some((m) => m.key === milestoneKey(e.what, e.board ?? null, e.ref, e.url));
    // A claim again of a log the agent left moves its work back; a join is kept once.
    if (e.kind === "took" && e.claim) return !reports.current.get(e.agent ?? "")?.has(`${e.board ?? ""}/${e.ref}`);
    if (e.kind === "took") return !(reports.took.get(`${e.board ?? ""}/${e.ref}`) ?? new Set()).has(e.agent ?? "");
    if (e.kind === "led") return !reports.led.has(`${e.board ?? ""}/${e.ref}`);
    // One attempt at a time for a pull request; a later merge is checked again.
    if (e.kind === "merge-check") return !reports.checks.some((c) => c.url === e.url);
    if (e.kind === "pr-seen") return !reports.prs.some((p) => p.url === e.url && (!e.base || p.base === e.base));
    return true;
  });
  for (const e of fresh) if (e.kind === "merge-check") e.id = randomUUID();
  if (!fresh.length || !remember(session, fresh)) return;
  startFlush(session, input, { urgent: fresh.some((e) => e.kind === "milestone" || e.kind === "pr-seen" || e.kind === "merge-check") });
}

// ---------------------------------------------------------------------------
// flush

export async function flush() {
  const session = sessionId({ env: process.env });
  if (!session) return;
  const stop = process.env.LOGBOOK_FLUSH_STOP === "1";
  const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const now = Date.now();
  const state = loadSession(session);
  let reports = loadSession(session, undefined, readReports);
  const logs = flushLogs(state, reports);
  // Nothing is sent for a session that has claimed no open log.
  if (!logs.length) return;
  const { boardOfUrl, callTool, ghField, rpc, serverFor } = await import("./flight-io.mjs");
  const server = serverFor(dir);
  if (!server) return;
  const fallback = state.board ?? knownBoards(session, state)[0] ?? boardOfUrl(server);
  const boardFor = (l) => l.board ?? fallback;
  let timers = loadTimers(session);
  if (capsDue(timers, now)) {
    const on = boardFor(logs.at(-1));
    if (!on) return;
    // What Logbook takes, read from its tool list: nothing is sent to a server that would misread it.
    const result = await rpc(server, on, "tools/list", {}, FLUSH_TIMEOUT_MS);
    const caps = result ? capsIn(result) : null;
    const patch = { capsAt: now, capsFailed: !caps, capsTouches: caps?.touches === true, capsStatuses: caps?.statuses === true };
    saveTimers(session, patch);
    timers = { ...timers, ...patch };
  }

  // Every call below is quiet (report-rules.mjs, QUIET): it hands the person
  // and the agent nothing, so no message meant for them is used up here.
  const call = (on, name, args) => callTool(server, on, name, { ...args, quiet: true }, FLUSH_TIMEOUT_MS);

  /**
   * One try at `key`, by this flush alone: taken first (two flushes never do
   * one twice), then said how it went, so one that failed is tried again.
   */
  const attempt = async (key, work) => {
    const by = randomUUID();
    if (!remember(session, [{ kind: "try", key, by }])) return;
    if (!holds(loadSession(session, undefined, readReports), key, by)) return;
    let ok = false;
    try {
      ok = (await work()) === true;
    } catch {}
    remember(session, [{ kind: "tried", key, by, ok }]);
  };

  /**
   * One report_run. The touches go added to what the run holds (the agent's
   * own, map parts and all), read first with a report of the ref alone; when
   * that can't be read, the touches are left out rather than replace them.
   * Remembered as sent only once Logbook took it, so a failed one goes again.
   */
  const send = async (d) => {
    const on = boardFor(d);
    const was = reports.sent.get(`${d.board ?? ""}/${d.ref}`) ?? { n: 0, base: null };
    const log = { ref: d.ref, ...(d.board ? { board: d.board } : {}) };
    let touches = null;
    if (d.touches) {
      const stored = touchesIn(await call(on, "report_run", { ref: d.ref, session }));
      if (stored) touches = withTouches(stored, d.touches);
    }
    // Refused (no_open_run: the run closed, or the session isn't on it) or unanswered: counted, and given up after TRIES_MAX.
    if (!touches && !d.base) return void remember(session, [{ kind: "unsent", ...log }]);
    const done = await call(on, "report_run", { ref: d.ref, session, ...(touches ? { touches } : {}), ...(d.base ? { base_branch: d.base } : {}) });
    if (!done) return void remember(session, [{ kind: "unsent", ...log }]);
    remember(session, [{ kind: "sent", ...log, n: touches ? d.n : was.n, ...(d.base ? { base: d.base } : was.base ? { base: was.base } : {}) }]);
  };

  if (timers.capsTouches) {
    // A pull request opened without --base: GitHub knows its base.
    for (const p of basesToAsk(reports, now).slice(-3)) {
      await attempt(baseKey(p), async () => {
        const base = await ghField(p.url, "baseRefName", FLUSH_TIMEOUT_MS);
        if (!isBranch(base)) return false;
        return remember(session, [{ kind: "pr-seen", url: p.url, ref: p.ref, ...(p.board ? { board: p.board } : {}), base, ...(p.agent ? { agent: p.agent } : {}) }]);
      });
    }
    reports = loadSession(session, undefined, readReports);
    const due = reportsDue({ logs, state: reports, timers, now, stop }).filter((d) => boardFor(d));
    if (due.length) {
      saveTimers(session, { sentAt: now });
      await Promise.all(due.map((d) => send(d)));
    }
  }

  if (!timers.capsStatuses) return;
  // A merge, confirmed by GitHub: what `gh pr merge` printed proves nothing.
  // Each attempt is its own check: a refused merge, then a real one, is asked twice.
  for (const c of checksDue(reports, now).slice(-3)) {
    await attempt(checkKey(c), async () => {
      const state = await ghField(c.url, "state", FLUSH_TIMEOUT_MS);
      if (!state) return false;
      if (state === "MERGED") return remember(session, [{ kind: "milestone", what: "merged", ref: c.ref, ...(c.board ? { board: c.board } : {}), url: c.url }]);
      return true;
    });
  }
  reports = loadSession(session, undefined, readReports);
  for (const m of milestonesDue({ logs, state: reports, now }).filter((t) => boardFor(t))) {
    const base = reports.prs.find((p) => p.url === m.url)?.base ?? null;
    // `from`: which of the person's sessions posted it, as send_message shows it.
    const post = { board: true, kind: "status", item: Number(m.ref.split("-").pop()), body: statusText(m, base), from: session.slice(0, 60) };
    await attempt(postKey(m), async () => Boolean(await call(boardFor(m), "send_message", post)));
  }
}
