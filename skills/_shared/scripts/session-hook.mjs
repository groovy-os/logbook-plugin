#!/usr/bin/env node
// The plugin's hooks that notice what a session does. No dependencies, no
// network, and never in the way: whatever happens it exits 0 in time, and a
// hook that fails is a claim not remembered, nothing more.
//
//   node session-hook.mjs noted    PostToolUse: remember a claim
//
// The hook's input comes on standard input. Of it only the tool's name, the
// refs, board and role it was called with, and the refs in Logbook's reply are
// read (session-rules.mjs), and only refs, boards, roles and times are kept.
// The session-start card is printed by harness-load.mjs, after the core.

import { readFileSync } from "node:fs";
import { claimsIn, parseHookInput, sessionId } from "./session-rules.mjs";
import { remember } from "./session-store.mjs";

function main(what) {
  const input = parseHookInput(readFileSync(0, "utf8"));
  if (!input) return;
  const session = sessionId({ env: process.env, input });
  if (what === "noted") remember(session, claimsIn(input));
}

try {
  main(process.argv[2]);
} catch (err) {
  if (process.env.LOGBOOK_HARNESS_DEBUG === "1") process.stderr.write(`session-hook: failed (${(err && err.name) || "error"})\n`);
}
