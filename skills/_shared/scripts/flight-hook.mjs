// The hooks for agents in flight, run by session-hook.mjs:
//
//   deliver   UserPromptSubmit, PostToolUse, Stop: put the session's waiting
//             warnings and notes in front of the agent (deliver-rules.mjs);
//             once that output is written, start `confirm`
//   confirm   in a process of its own, that nobody waits for: tell Logbook
//             which of the messages were put in front of the agent
//   touched   PreToolUse on Edit, Write, MultiEdit, NotebookEdit: remember the
//             path inside its repository (report-rules.mjs); PostToolUse on
//             Bash: start `flush` when a worktree reported for a log is due a
//             look (git runs there, never here)
//   reported  PostToolUse on Logbook claims and reports and on `gh pr`, and
//             Stop: remember claims, pull requests, base branches and
//             milestones, and start `flush` when something is due
//   flush     in a process of its own, that nobody waits for: find the files
//             changed in the worktrees reported for the session's logs, send
//             touches and base branches with report_run, and post milestones
//             as statuses
//
// Like the other hooks they exit 0 and say nothing when anything goes wrong,
// and send nothing where no Logbook key is found (flight-io.mjs).

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOARDS_MAX, FETCH_TIMEOUT_MS, READ_MAX, ackedIn, confirmList, fetchDue, hookOutputWith, isSlug, pendingIn, readDelivery, readerFrom, readerHints, retryAfter, shownEvents, toConfirm, toHold } from "./deliver-rules.mjs";
import { BASELINE_MAX, SCAN_PATHS_MAX, SEND_EVERY_MS, basesToAsk, capsDue, capsIn, changedSince, editedPath, baseKey, checkKey, checksDue, flushDue, holds, isBranch, keptPath, milestoneKey, milestonesDue, ownWorktree, postKey, readReports, reportsDue, reportsIn, scanKey, scansDue, statusText, touchesIn, withTouches } from "./report-rules.mjs";
import { mainCheckout } from "../../harness/scripts/harness-io.mjs";
import { claimsIn, sessionId } from "./session-rules.mjs";
import { loadSession, loadTimers, realPath, remember, repoOf, saveTimers, sessionFile } from "./session-store.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "session-hook.mjs");
/** How long one request of `flush` may take: nobody waits for it. */
const FLUSH_TIMEOUT_MS = 8_000;
/** How long the board's own file may take to read, when nothing else names a board. */
const BOARD_FILE_MS = 250;
/** How long git may take to say the branch and top folder the read names. */
const WHERE_MS = 300;

const dirOf = (input) => process.env.CLAUDE_PROJECT_DIR || (input && typeof input.cwd === "string" && input.cwd) || process.cwd();
/** The folder the session is in now: where it was moved to (a worktree, /cd) before where it started. */
const hereOf = (input) => (input && typeof input.cwd === "string" && input.cwd) || process.env.CLAUDE_PROJECT_DIR || process.cwd();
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

/**
 * Which agent of the session asks (deliver-rules.mjs readerHints): the
 * worktree it reported for its log, else the folder it is in, with that
 * folder's branch, and the machine. One cheap git call, and no other.
 */
async function whereFrom(input, state, session, { gitWhere, hostName }) {
  const reported = ownWorktree(loadSession(session, undefined, readReports), openLogs(state));
  return readerHints({ reported, git: await gitWhere(reported ?? hereOf(input), WHERE_MS), host: hostName() });
}

/**
 * The messages waiting on the session's boards: { messages, more, failure,
 * confirming, again, hints }. `confirming`: the boards whose answer holds them
 * until confirmed; `again`: [{ board, id }] offered again there that were
 * shown; `hints`: what the read said of the agent, for its confirm.
 */
async function fetchPending(input, session, shown) {
  const none = { messages: [], more: false, failure: null, confirming: new Set(), again: [], hints: {} };
  const io = await import("./flight-io.mjs");
  const { boardOf, boardOfUrl, pending, serverFor } = io;
  const dir = dirOf(input);
  const server = serverFor(dir);
  if (!server) return none;
  const state = loadSession(session);
  const boards = knownBoards(session, state);
  const fromUrl = boardOfUrl(server);
  if (fromUrl && !boards.includes(fromUrl)) boards.push(fromUrl);
  if (!boards.length) {
    const found = await boardOf(dir, server, BOARD_FILE_MS);
    if (!isSlug(found)) return none;
    remember(session, [{ kind: "seen-board", board: found }]);
    boards.push(found);
  }
  // The read's time includes git's: the hook still ends inside its budget.
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const hints = await whereFrom(input, state, session, io).catch(() => ({}));
  const answers = await Promise.all(boards.slice(0, BOARDS_MAX).map(async (board) => ({ board, r: await pending(server, board, session, signal, hints) })));
  const messages = [];
  const confirming = new Set();
  const again = [];
  let more = false;
  for (const { board, r } of answers) {
    if (r.failure) continue;
    const got = pendingIn(r.body, board, shown);
    messages.push(...got.messages);
    if (got.messages.length >= READ_MAX) more = true;
    if (got.confirm) confirming.add(board);
    again.push(...got.again.map((id) => ({ board, id })));
  }
  const failed = answers.filter((a) => a.r.failure);
  return { messages, more, failure: failed.length === answers.length && failed.length ? failed[0].r.failure : null, confirming, again, hints };
}

/**
 * What to print for this event, and what to do once it is written:
 * { out, written }. `out` is "" almost always. The caller writes `out` and,
 * only when that write has returned without error, calls `written()`; a hook
 * that never gets there (killed, timed out, its output refused) has shown
 * nothing and confirms nothing, so Logbook offers the messages again.
 */
export async function deliver(input, session) {
  const nothing = { out: "", written: () => {} };
  // A subagent's hooks carry its parent's id: what it fetched would be the parent's.
  if (typeof input.agent_id === "string") return nothing;
  const event = input.hook_event_name;
  const acks = ackedIn(input);
  if (acks.length) remember(session, acks);
  const now = Date.now();
  const state = loadSession(session, undefined, readDelivery);
  let got = { messages: [], more: false, confirming: new Set(), again: [], hints: {} };
  if (fetchDue({ event, timers: loadTimers(session), now })) {
    // Marked before it is asked: a Logbook that can't be reached isn't asked at every tool call.
    saveTimers(session, { fetchedAt: now });
    got = await fetchPending(input, session, state);
    if (got.failure) saveTimers(session, { retryAt: retryAfter(got.failure, now) });
    // A Logbook that doesn't hold them counted them delivered when it answered: remembered now, as before.
    const unheld = got.messages.filter((m) => !got.confirming.has(m.board));
    if (unheld.length) remember(session, shownEvents(unheld));
  }
  const fresh = got.messages;
  let hold = toHold({ input, state, fresh });
  // A message Logbook holds until it is confirmed is offered again when this
  // hook never writes: its hold is remembered with it, once written. Any other
  // is remembered first, and only then held: it can be missed, never held twice.
  const confirmed = (id) => got.confirming.has(fresh.find((m) => m.id === id)?.board);
  const holdNow = hold.filter((id) => !confirmed(id));
  if (holdNow.length && !remember(session, holdNow.map((id) => ({ kind: "held", id })))) hold = hold.filter(confirmed);
  const holdLater = hold.filter(confirmed);
  const { out, ids } = hookOutputWith({ event, messages: fresh, more: got.more, hold });
  const groups = toConfirm({ messages: fresh, ids, again: got.again, confirming: got.confirming });
  if (!groups.length) return { out, written: () => {} };
  return {
    out,
    written: () => {
      // Shown only now that it was written: a message never written is shown when it is offered again.
      const shown = fresh.filter((m) => got.confirming.has(m.board) && ids.includes(m.id));
      const events = [...holdLater.map((id) => ({ kind: "held", id })), ...shownEvents(shown)];
      if (events.length) remember(session, events);
      startConfirm(session, input, groups, got.hints);
    },
  };
}

/** Start `confirm` for `groups` ([{ board, ids }]), with the read's `hints`, in a process nobody waits for. */
function startConfirm(session, input, groups, hints) {
  const env = { ...process.env, LOGBOOK_SESSION_ID: session, LOGBOOK_CONFIRM: JSON.stringify(groups), LOGBOOK_READER: JSON.stringify(hints), CLAUDE_PROJECT_DIR: dirOf(input) };
  try {
    // For tests only: the confirm runs before the hook returns, so nothing is left writing.
    if (process.env.LOGBOOK_FLUSH_WAIT === "1") return void spawnSync(process.execPath, [HOOK, "confirm"], { stdio: "ignore", env, timeout: 20_000 });
    spawn(process.execPath, [HOOK, "confirm"], { detached: true, stdio: "ignore", env }).unref();
  } catch {}
}

/**
 * Tell Logbook which messages were put in front of the agent: one request a
 * board, tried once, with the branch, worktree and machine the read sent.
 * Silent whatever it answers; a message whose confirm did not land is offered
 * again later and confirmed then, never shown twice.
 */
export async function confirmShown() {
  const session = sessionId({ env: process.env });
  const groups = confirmList(process.env.LOGBOOK_CONFIRM);
  if (!session || !groups.length) return;
  const { confirm, serverFor } = await import("./flight-io.mjs");
  const server = serverFor(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  if (!server) return;
  const signal = AbortSignal.timeout(FLUSH_TIMEOUT_MS);
  const hints = readerFrom(process.env.LOGBOOK_READER);
  await Promise.all(groups.map((g) => confirm(server, g.board, session, g.ids, signal, hints).catch(() => false)));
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

/** The top folders of the worktrees reported for the logs `agent` works on now. */
function reportedTrees(reports, agent) {
  const out = [];
  for (const key of reports.current.get(agent) ?? []) {
    const wt = reports.worktrees.get(key);
    const top = wt && repoOf(join(wt.path, "x"), { cwd: wt.path });
    if (top) out.push(realPath(top));
  }
  return out;
}

/** A repository as git keeps it: a linked worktree is its main checkout's. */
const repoId = (root) => realPath(mainCheckout(root) ?? root);

export function touched(input, session) {
  // After a shell command: a look in the log's worktree, by the flush, at most once a minute.
  if (input.hook_event_name === "PostToolUse") {
    if (input.tool_name !== "Bash") return;
    const reports = loadSession(session, undefined, readReports);
    if (reports.worktrees.size && flushLogs(loadSession(session), reports).some((l) => reports.worktrees.has(`${l.board ?? ""}/${l.ref}`))) startFlush(session, input);
    return;
  }
  const file = editedPath(input);
  if (!file) return;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const abs = realPath(resolve(cwd, file));
  const root = repoOf(abs, { cwd });
  if (!root) return;
  const agent = agentOf(input);
  const reports = loadSession(session, undefined, readReports);
  // Only the project's own repository, or the worktree reported for the agent's log: a file in any other is no part of this work.
  const project = repoOf(join(dirOf(input), "x"), { cwd });
  const own = project && repoId(root) === repoId(project);
  if (!own && !reportedTrees(reports, agent).some((wt) => wt === realPath(root))) return;
  const path = keptPath(relative(realPath(root), abs));
  if (!path) return;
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
  // A worktree just reported is looked in at once, so what was changed there before is told apart from what comes after.
  startFlush(session, input, { urgent: fresh.some((e) => e.kind === "milestone" || e.kind === "pr-seen" || e.kind === "merge-check" || e.kind === "worktree") });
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

  // The worktrees reported for the logs: what was changed there when first
  // looked in, then what has changed since, as each log's touches.
  const scans = scansDue({ logs, state: reports, timers, now, stop });
  if (scans.length) {
    const { gitChanges, gitTree } = await import("./flight-io.mjs");
    // Each folder is looked in once, for every log that has it; the ones
    // looked in longest ago go first, so none waits behind the others.
    const paths = [...new Set(scans.map((d) => d.path))]
      .sort((a, b) => (timers[scanKey(a)] ?? 0) - (timers[scanKey(b)] ?? 0))
      .slice(0, SCAN_PATHS_MAX);
    const looked = {};
    for (const path of paths) {
      const tree = await gitTree(path, FLUSH_TIMEOUT_MS);
      // Not answered (no folder there yet, git busy or slow): nothing is
      // remembered for its logs, and the next flush asks again, after the
      // folders waiting longer.
      if (!tree) {
        looked[scanKey(path)] = now;
        continue;
      }
      const changes = new Map();
      const changesSince = async (base) => {
        if (!changes.has(base)) changes.set(base, await gitChanges(tree.top, base, FLUSH_TIMEOUT_MS));
        return changes.get(base);
      };
      for (const d of scans.filter((s) => s.path === path)) {
        const log = { ref: d.ref, ...(d.board ? { board: d.board } : {}) };
        const tag = d.agent ? { agent: d.agent } : {};
        // A repository's main checkout is where other people's uncommitted work lives: never looked in.
        // Remembered, so it is asked once, not at every flush.
        if (!tree.linked) {
          if (!d.baseline) remember(session, [{ kind: "baseline", ...log, wt: d.path, head: null, dirty: [], unlinked: true, ...tag }]);
          continue;
        }
        if (!d.baseline) {
          const snap = await changesSince(undefined);
          if (!snap) continue;
          remember(session, [{ kind: "baseline", ...log, wt: d.path, head: tree.head, dirty: snap.dirty.slice(0, BASELINE_MAX), ...(snap.dirty.length > BASELINE_MAX ? { over: true } : {}), ...tag }]);
          continue;
        }
        looked[scanKey(path)] = now;
        const got = await changesSince(d.baseline.head);
        if (!got) continue;
        const key = `${d.board ?? ""}/${d.ref}`;
        const known = new Set(reports.touches.filter((t) => t.logs?.has(key)).map((t) => t.path));
        const fresh = changedSince(d.baseline, got, known);
        if (fresh.length) remember(session, fresh.map((p) => ({ kind: "touch", path: p, ...log, ...tag })));
      }
    }
    if (Object.keys(looked).length) saveTimers(session, looked);
    reports = loadSession(session, undefined, readReports);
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
