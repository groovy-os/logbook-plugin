#!/usr/bin/env node
// The plugin's hooks on what a session does. No dependencies, and never in the
// way: whatever goes wrong it exits 0 in time having said nothing, which leaves
// a claim not remembered or a change let through.
//
//   node session-hook.mjs noted    PostToolUse: remember a claim
//   node session-hook.mjs before   PreToolUse: on a board that works log first,
//                                  refuse a change to code while the session has
//                                  no open log
//   node session-hook.mjs said     UserPromptSubmit: the person's "no log
//                                  needed"; and, now and then, `closed`, in a
//                                  process of its own so that nobody waits
//   node session-hook.mjs closed   ask Logbook which of the logs are closed
//
// A hook's input comes on standard input. Of it are read: the tool's name; a
// Logbook call's refs, board and role, and the refs in its reply; the path of a
// file about to be written; whether a shell command is a git commit; whether a
// typed line starts "no log needed". Kept are refs, boards, roles, yes or no,
// and times (session-rules.mjs has every rule, session-store.mjs the file).
// `closed` alone uses the network, and sends the person's key only where the
// harness loader does (harness-io.mjs). The card at a session's start is
// printed by harness-load.mjs, after the core.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changeIn, checkDue, claimsIn, gateShut, parseHookInput, refusal, saysNoLog, sessionId, sessionLogs, startedFor } from "./session-rules.mjs";
import { loadSession, remember, repoOf } from "./session-store.mjs";

const say = (words) => {
  if (process.env.LOGBOOK_HARNESS_DEBUG === "1") process.stderr.write(`session-hook: ${words}\n`);
};

function before(input, session) {
  const state = loadSession(session);
  if (state.gates.length === 0 || state.lifted) return;
  const doing = changeIn(input);
  if (!doing) return;
  const started = startedFor(process.env);
  if (doing.change !== "words") {
    if (!gateShut(state, started)) return;
    if (doing.change === "file" && !repoOf(doing.path, { cwd: input.cwd || process.cwd() })) return;
  }
  const reason = refusal({ change: doing.change, board: state.board, session, logs: sessionLogs(state, started), subagent: typeof input.agent_id === "string" });
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
}

function said(input, session) {
  const state = loadSession(session);
  if (state.gates.length === 0 || state.lifted) return;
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
  const input = parseHookInput(readFileSync(0, "utf8"));
  const session = input && sessionId({ env: process.env, input });
  if (!session) return;
  if (what === "noted") remember(session, claimsIn(input));
  else if (what === "before") before(input, session);
  else if (what === "said") said(input, session);
}

main(process.argv[2]).catch((err) => say(`failed (${(err && err.name) || "error"})`));
