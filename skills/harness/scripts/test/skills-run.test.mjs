// logbook:build reports into the log's run as it works, with `report_run`,
// and only when the loaded tool list has that tool. These read the SKILL.md
// files, like skills-noop.test.mjs: the skills are prose, and this keeps the
// prose honest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const build = readFileSync(join(SKILLS, "build", "SKILL.md"), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

// One section of the skill, from its heading to the next heading of that level.
const section = (heading) => {
  const at = build.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `build has a "${heading}" section`);
  const end = build.indexOf("\n## ", at + 1);
  return flat(build.slice(at, end < 0 ? undefined : end));
};

// One numbered step of the checklist, up to the next step.
const step = (n) => {
  const at = build.search(new RegExp(`^${n}\\. \\*\\*`, "m"));
  assert.ok(at >= 0, `build has a step ${n}`);
  const rest = build.slice(at + 1);
  const end = rest.search(/^(\d+\. \*\*|## )/m);
  return flat(end < 0 ? rest : rest.slice(0, end));
};

const RUN = "Reporting into the run";

test("build reports into the run only when the loaded tool list has report_run", () => {
  const text = section(RUN);
  assert.match(text, /\*\*Only when the loaded tool list has `report_run`\.\*\*/);
  // Without the tool: exactly as before, and not a word about runs.
  assert.match(text, /skip this section and every `→ report_run` line below, build exactly as this skill says, and mention runs nowhere/);
  // The schema-gated rule the other skills use: read, never probe.
  assert.match(text, /Read the tool list; never test by calling it\./);
});

test("build names report_run at each fixed point", () => {
  const at = {
    1: /→ report_run: step `claimed`/,
    2: /→ report_run: step `branch`/,
    3: /→ report_run: a step `task_done` for each task/,
    5: /→ report_run: a step `tests` for each run/,
    6: /→ report_run: a step `tests` for the pre-flight/,
    7: /→ report_run: once the pull request is open, one call with the step `pr_opened`, `pr`, the `summary`, every criterion, and `state: "ready_for_review"`/,
    9: /→ report_run: send the note's \*\*Risks \/ follow-ups\*\* as `risks` and its \*\*Files\*\* as `touches`/,
  };
  for (const [n, re] of Object.entries(at)) assert.match(step(n), re, `step ${n}`);
});

test("the section says what a step is, and that every step carries a key", () => {
  const text = section(RUN);
  for (const kind of ["claimed", "branch", "task_done", "tests", "subagent", "pr_opened", "note"]) assert.ok(text.includes(`\`${kind}\``), kind);
  assert.match(text, /\*\*Every step carries a `key`\*\*/);
  assert.match(text, /`<ref>:<kind>:<short id>`/);
  // Each subagent launched is a step, with what it was for; a tool call is not.
  assert.match(text, /each subagent you launch, with what it is for/);
  assert.match(text, /never one per edit, command or file read/);
});

test("the section carries the summary limit, the criterion states and the run states", () => {
  const text = section(RUN);
  assert.match(text, /at most 280 characters/);
  for (const state of ["met", "not_met", "disputed", "working", "waiting_on_person", "ready_for_review"]) assert.ok(text.includes(`\`${state}\``), state);
  assert.match(text, /a line of evidence/);
});

test("a claimed log with no run gets one from its first report", () => {
  assert.match(section(RUN), /no `run` key[^.]*: the first `report_run` on the log opens its run/);
});

test("a failed report_run never fails the build", () => {
  const text = section(RUN);
  assert.match(text, /\*\*A failed `report_run` never fails the build\.\*\*/);
  for (const code of ["no_open_run", "in_another_run", "validation_failed", "not_found", "conflict"]) assert.ok(text.includes(`\`${code}\``), code);
  assert.match(text, /carry on with the build/);
});

test("on another board, report_run goes with board or under Writes not made", () => {
  const text = section(RUN);
  assert.match(text, /pass `board` when `list_boards`' `accepts_board` lists `report_run`/);
  assert.match(text, /\*\*Writes not made\*\*/);
  const shared = flat(readFileSync(join(SKILLS, "_shared", "board.md"), "utf8"));
  assert.match(shared, /`report_run`[^.]*`accepts_board` lists it/);
});

test("report_run is one of the writes build owns", () => {
  assert.match(section("Writes you own"), /`report_run` \(when the loaded tool list has it\)/);
});
