#!/usr/bin/env node
// The plugin's hooks on what a session does. No dependencies, and never in the
// way: whatever goes wrong it exits 0 in time having said nothing, which leaves
// a claim not remembered or a change let through.
//
//   node session-hook.mjs noted    PostToolUse: remember a claim and, where the
//                                  board has a closing check, a pull request
//                                  opened and what was reported about it
//   node session-hook.mjs before   PreToolUse: on a board that works log first,
//                                  refuse a change to code while the session has
//                                  no open log
//   node session-hook.mjs said     UserPromptSubmit: the person's "no log
//                                  needed"; and, now and then, `closed`, in a
//                                  process of its own so that nobody waits
//   node session-hook.mjs stopping Stop: the closing check, once for each log
//   node session-hook.mjs closed   ask Logbook which of the logs are closed
//   node session-hook.mjs deliver  UserPromptSubmit, PostToolUse, Stop: the
//                                  warnings and notes waiting for the session
//   node session-hook.mjs confirm  say which of them were shown, in a process
//                                  of its own
//   node session-hook.mjs touched  PreToolUse: the path of a file about to be
//                                  changed, inside its repository; PostToolUse
//                                  on Bash: let the flush look in the log's
//                                  worktree
//   node session-hook.mjs reported PostToolUse, Stop: claims, pull requests,
//                                  base branches and milestones to report
//   node session-hook.mjs flush    send them, in a process of its own
//                                  (the last five: flight-hook.mjs)
//
// A hook's input comes on standard input. Of it are read: the tool's name; a
// Logbook call's refs, board and role, and the refs in its reply; the path of a
// file about to be written; whether a shell command is a git commit, or opened a
// pull request and which of the session's logs it names; whether a typed line
// starts "no log needed". Kept are refs, boards, roles, yes or no, and times
// (session-rules.mjs has every rule, session-store.mjs the file).
// `closed`, `deliver` and `flush` use the network, and send the person's key
// only where the harness loader does; `closed` alone asks through their
// `logbook` command line (harness-io.mjs) when there is no key. What
// `deliver`, `confirm`, `touched`, `reported` and `flush` read and keep is
// said in deliver-rules.mjs and report-rules.mjs: among it, a changed file's
// path inside its repository (never what is in it), the folder reported as a
// log's worktree, and the ids of messages shown. The card at a session's start is
// printed by harness-load.mjs, after the core.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changeIn, checkDue, claimsIn, closingQuestions, endingsIn, gateShut, parseHookInput, refusal, saysNoLog, sessionId, sessionLogs, startedFor, toAsk } from "./session-rules.mjs";
import { loadSession, remember, repoOf } from "./session-store.mjs";

/** The longest `deliver` runs: the read's own timeout is shorter. */
const DELIVER_MAX_MS = 1_450;

const say = (words) => {
  if (process.env.LOGBOOK_HARNESS_DEBUG === "1") process.stderr.write(`session-hook: ${words}\n`);
};

function noted(input, session) {
  const events = claimsIn(input);
  const state = loadSession(session);
  if (state.gates.includes("closing-check")) {
    for (const { dir, ...event } of endingsIn(input, state, startedFor(process.env))) {
      if (event.kind !== "pr") events.push(event);
      else {
        const cwd = input.cwd || process.cwd();
        const repo = repoOf(join(resolve(cwd, dir ?? "."), "x"), { cwd });
        events.push({ ...event, map: Boolean(repo && existsSync(join(repo, ".logbook", "map"))) });
      }
    }
  }
  remember(session, events);
}

function stopping(input, session) {
  const state = loadSession(session);
  const prs = toAsk(input, state);
  if (prs.length === 0) return;
  // Remembered first, and only then asked: it can be missed, never asked twice.
  if (!remember(session, prs.map((p) => ({ kind: "asked", ref: p.ref, ...(p.board ? { board: p.board } : {}) })))) return;
  process.stdout.write(JSON.stringify({ decision: "block", reason: closingQuestions({ prs, board: state.board, session, proposed: state.proposed, cli: state.cli }) }));
}

function before(input, session) {
  const state = loadSession(session);
  if (!state.gates.includes("log-first") || state.lifted) return;
  const doing = changeIn(input);
  if (!doing) return;
  const started = startedFor(process.env);
  if (doing.change !== "words") {
    if (!gateShut(state, started)) return;
    if (doing.change === "file" && !repoOf(doing.path, { cwd: input.cwd || process.cwd() })) return;
  }
  const reason = refusal({ change: doing.change, board: state.board, session, logs: sessionLogs(state, started), subagent: typeof input.agent_id === "string", cli: state.cli });
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
}

function said(input, session) {
  const state = loadSession(session);
  if (!state.gates.includes("log-first") || state.lifted) return;
  if (saysNoLog(input.prompt)) {
    if (remember(session, [{ kind: "lifted" }])) process.stdout.write("The person said this session needs no log: changes are no longer held back.\n");
    return;
  }
  if (!checkDue(state, startedFor(process.env), Date.now())) return;
  // Marked before it is asked: a Logbook that can't be reached isn't asked at every prompt.
  remember(session, [{ kind: "checked" }]);
  spawn(process.execPath, [fileURLToPath(import.meta.url), "closed"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, LOGBOOK_SESSION_ID: session },
  }).unref();
}

async function closed() {
  const session = sessionId({ env: process.env });
  const { statuses } = await import("./session-status.mjs");
  const state = loadSession(session);
  const asked = sessionLogs(state, startedFor(process.env)).map((l) => ({ ...l, on: l.board ?? state.board }));
  const now = await statuses(asked, process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const changed = asked.filter((l) => now.has(`${l.on}/${l.ref}`) && now.get(`${l.on}/${l.ref}`) !== l.closed);
  remember(session, changed.map((l) => ({ kind: "status", ref: l.ref, ...(l.board ? { board: l.board } : {}), closed: !l.closed })));
}

async function main(what) {
  if (what === "closed") return closed();
  if (what === "flush") {
    setTimeout(() => process.exit(0), 60_000).unref();
    return (await import("./flight-hook.mjs")).flush();
  }
  if (what === "confirm") {
    setTimeout(() => process.exit(0), 20_000).unref();
    return (await import("./flight-hook.mjs")).confirmShown();
  }
  // Whatever happens, the agent is not kept waiting past 1.5 seconds, and is told nothing.
  if (what === "deliver") setTimeout(() => process.exit(0), DELIVER_MAX_MS).unref();
  const input = parseHookInput(readFileSync(0, "utf8"));
  const session = input && sessionId({ env: process.env, input });
  if (!session) return;
  if (what === "noted") noted(input, session);
  else if (what === "before") before(input, session);
  else if (what === "said") said(input, session);
  else if (what === "stopping") stopping(input, session);
  else if (what === "deliver") {
    const { out, written } = await (await import("./flight-hook.mjs")).deliver(input, session);
    // Confirmed only once the output holding the messages was written: a write that failed shows nothing.
    if (!out) return written();
    process.stdout.on("error", () => {});
    await new Promise((resolve) => process.stdout.write(out, (err) => resolve(err ? null : written())));
  } else if (what === "touched") (await import("./flight-hook.mjs")).touched(input, session);
  else if (what === "reported") (await import("./flight-hook.mjs")).reported(input, session);
}

main(process.argv[2]).catch((err) => say(`failed (${(err && err.name) || "error"})`));
