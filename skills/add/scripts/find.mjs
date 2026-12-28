#!/usr/bin/env node
// Where a find goes, when the log being built is in a project. Reads one JSON
// object with the agent's answers from standard input, and prints do=, needed=,
// why= and reason=. No dependencies, no network, nothing written. The rule is
// in find-rules.mjs, the questions in references/finds.md.
//
// Exit codes: 0 answered, 3 the answers can't be read (nothing on stdout).

import { readFileSync } from "node:fs";
import { decide, FIELDS, logRef, projectRef } from "./find-rules.mjs";

class Unreadable extends Error {}

function read() {
  let given;
  try {
    given = JSON.parse(process.stdin.isTTY ? "" : readFileSync(0, "utf8"));
  } catch {
    throw new Unreadable("no JSON it can read on standard input");
  }
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw new Unreadable("the answers are one JSON object");
  const stray = Object.keys(given).find((key) => !FIELDS.includes(key));
  if (stray !== undefined) throw new Unreadable(`${JSON.stringify(stray)} is not a key here: ${FIELDS.join(", ")}`);
  if (given.project === undefined) throw new Unreadable(`"project" is missing: the log's work_project, or null when its reply has none`);
  if (given.project === null) return given;
  if (!projectRef(given.project)) throw new Unreadable(`"project" is the log's work_project, such as PRJ-4: a board's name isn't one`);
  if (!logRef(given.log)) throw new Unreadable(`"log" is the ref of the log you are on, such as LOG-12`);
  return given;
}

try {
  const { do: what, needed, why, reason } = decide(read());
  const lines = { do: what, needed: needed === undefined ? undefined : needed ? "yes" : "no", why, reason };
  process.stdout.write(Object.entries(lines).map(([k, v]) => (v === undefined ? "" : `${k}=${v}\n`)).join(""));
} catch (e) {
  process.stderr.write(`find: ${e.message}\nNo answer is never a yes: file nothing until this answers, and if it can't, record the find.\n`);
  process.exitCode = 3;
}
