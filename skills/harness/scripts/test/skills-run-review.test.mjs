// logbook:loop reports each review round into the log's run, with `report_run`,
// and only when the session lists that tool (loaded, or deferred by name). The
// orchestrator sends it; the reviewer writes nothing to logbook. These read the
// SKILL.md files, like skills-run.test.mjs: the skills are prose, and this
// keeps the prose honest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
const loop = read("loop");
const review = read("review");
const flat = (text) => text.replace(/\s+/g, " ");

// One section of a skill, from its heading to the next heading of that level.
// `until` names the next heading when the section holds a fenced "## " line of its own.
const section = (skill, heading, raw = false, until = "") => {
  const at = skill.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `the skill has a "${heading}" section`);
  const end = skill.indexOf(`\n## ${until}`, at + 1);
  assert.ok(!until || end > at, `"${until}" follows "${heading}"`);
  const text = skill.slice(at, end < 0 ? undefined : end);
  return raw ? text : flat(text);
};

// One numbered step of the loop's per-unit loop (Step 3), up to the next step.
const step = (n) => {
  const body = section(loop, "Step 3 — The per-unit loop", true);
  const at = body.search(new RegExp(`^${n}\\. \\*\\*`, "m"));
  assert.ok(at >= 0, `the per-unit loop has a step ${n}`);
  const rest = body.slice(at + 1);
  const end = rest.search(/^\d+\. \*\*/m);
  return flat(end < 0 ? rest : rest.slice(0, end));
};

const RUN = "Reporting the review into the run";
// The rows of the section's step table, keyed by the "When" cell.
const rows = () =>
  section(loop, RUN, true)
    .split("\n")
    .filter((line) => line.trimStart().startsWith("| "))
    .map((line) => line.trim().slice(1, -1).split(" | ").map((cell) => cell.trim()));
const row = (when) => {
  const found = rows().find((cells) => cells[0].startsWith(when));
  assert.ok(found, `the step table has a row for "${when}"`);
  const [, kind, key, text, state] = found;
  return { kind, key, text, state };
};

test("the loop reports only when the session lists report_run, loaded or deferred", () => {
  const text = section(loop, RUN);
  // The gate, word for word as logbook:build has it.
  const build = section(read("build"), "Reporting into the run");
  for (const sentence of [
    "**Only when this session lists `report_run`.**",
    "The tool counts when the session lists it among its tools, loaded or deferred by name: a deferred tool's schema is not loaded until you fetch it (with ToolSearch), so fetch it first, then use it.",
    "It is absent only when it is listed nowhere.",
    "Read the tool list; never test by calling it.",
  ]) {
    assert.ok(text.includes(sentence), sentence);
    assert.ok(build.includes(sentence), `build has: ${sentence}`);
  }
  // Without the tool: exactly as before, and not a word about runs.
  assert.match(text, /skip this section and every `→ report_run` line below, run the loop exactly as this skill says, and mention runs nowhere/);
});

test("outside its section, the loop names report_run only in → call-outs and the single-writer rule", () => {
  const at = loop.indexOf(`\n## ${RUN}\n`);
  const end = loop.indexOf("\n## ", at + 1);
  const outside = loop.slice(0, at) + loop.slice(end);
  for (const line of outside.split("\n").filter((l) => l.includes("report_run"))) {
    assert.ok(/^\s*→ report_run: /.test(line) || line.startsWith("**Single-writer rule.**"), line);
  }
});

test("the orchestrator sends the report, after the reviewer returns; the reviewer never does", () => {
  const text = section(loop, RUN);
  assert.match(text, /\*\*You send it, after the reviewer returns its verdict\.\*\*/);
  assert.match(text, /The reviewer is read-only against logbook and never calls `report_run`, whatever its session lists/);
  assert.match(text, /without reading the PR comment again/);
  // The builder's own steps are the builder's.
  assert.match(text, /The builder reports its own build into it[^.]*; never repeat its steps\./);
});

test("the single-writer rule lists report_run among the orchestrator's writes and build's own", () => {
  const rule = loop.split("\n").find((l) => l.startsWith("**Single-writer rule.**"));
  assert.ok(rule, "the loop has its single-writer rule");
  assert.ok(rule.includes("*you* record them (`update_item`, `add_note`, `create_item`, and `report_run` when this session lists it)"));
  assert.ok(rule.includes("(its own `complete_task` / `add_links` / `add_note` / `status=stuck`, and `report_run` when its session lists it)"));
  assert.ok(rule.includes("A reviewer never calls `report_run`: you report its verdict."));
  // The rule itself stands.
  assert.ok(rule.includes("Only the orchestrator writes to logbook."));
  assert.ok(rule.includes("**read-only against logbook**"));
});

test("a review round is a `review` step, keyed by the PR and the round", () => {
  for (const when of ["The reviewer returns CHANGES REQUESTED", "The reviewer returns READY FOR HUMAN REVIEW"]) {
    const r = row(when);
    assert.equal(r.kind, "`review`", when);
    assert.equal(r.key, "`<ref>:review:pr<PR number>:round<n>`", when);
  }
  const text = section(loop, RUN);
  assert.match(text, /\*\*Every step carries a `key`\*\*/);
  assert.match(text, /A key names one event and is never used for another: a review round's key carries the PR number and the round number, so no two rounds can collide\./);
  // A second loop run on the same pull request starts its rounds again.
  assert.match(text, /A `duplicate` in the reply's `reported\.steps` on a step you had not sent before means an earlier loop run on this pull request used the key: send it again with the time added/);
  // The rule covers both keys a second loop run can meet again: the round's and the stuck note's.
  assert.match(text, /send it again with the time added \(`…:round<n>:<time>` for a `review` step, `…:stuck:<time>` for the stuck `note`\)\./);
});

test("CHANGES REQUESTED: the verdict, the round, the count of blocking findings; the run goes back to working", () => {
  const r = row("The reviewer returns CHANGES REQUESTED");
  assert.equal(r.text, "`Review round <n> of PR #<PR number>: CHANGES REQUESTED, <k> blocking findings. First: <the first Must fix line>`");
  assert.equal(r.state, "`working`");
  const text = section(loop, RUN);
  assert.match(text, /`<k>` is the count of Must fix items\. A count of one reads `1 blocking finding`, not `1 blocking findings`\./);
  assert.match(text, /CHANGES REQUESTED returns the run to `working`/);
  // The line fits the server's limit without losing what it is for.
  assert.match(text, /`text` is one line of at most 300 characters: cut the quoted finding to fit, never the verdict, the round or the count\./);
});

test("READY FOR HUMAN REVIEW: the verdict, the round, no blocking findings; the run is ready_for_review", () => {
  const r = row("The reviewer returns READY FOR HUMAN REVIEW");
  assert.equal(r.text, "`Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW, 0 blocking findings.`");
  assert.equal(r.state, "`ready_for_review`");
  assert.match(section(loop, RUN), /READY FOR HUMAN REVIEW sets `ready_for_review`\./);
});

test("at the fix-round cap: waiting_on_person, with a note saying why as the newest step", () => {
  const r = row("The unit hits the fix-round cap");
  assert.equal(r.kind, "`note`");
  assert.equal(r.key, "`<ref>:note:pr<PR number>:stuck`");
  assert.equal(r.text, "`Stuck at the fix-round cap after <n> rounds on PR #<PR number>: <the recurring objection>`");
  assert.equal(r.state, "`waiting_on_person`");
  const text = section(loop, RUN);
  assert.match(text, /At the cap the run is `waiting_on_person`: that round's `review` step is sent as for any CHANGES REQUESTED, but with `state: "waiting_on_person"` in place of `working`/);
  assert.match(text, /the `note` step goes last in the same call's `steps`: steps are stored in the order sent, so the recurring objection is the run's newest step/);
  // The only time format the section gives is the key's, which the server refuses as `at`.
  assert.doesNotMatch(text, /`at`/);
});

test("each reviewer dispatched is a subagent step, keyed by the time", () => {
  const r = row("You dispatch a reviewer");
  assert.equal(r.kind, "`subagent`");
  assert.equal(r.key, "`<ref>:subagent:<time>`");
  assert.equal(r.text, "`Fresh-eyes reviewer for PR #<PR number>, round <n>`");
  assert.equal(r.state, "unchanged");
  assert.match(section(loop, RUN), /`<time>` is the UTC time to the second/);
});

test("the loop names report_run where each thing happens", () => {
  assert.match(step(2), /→ report_run: a step `subagent` for each reviewer you dispatch, saying the pull request and the round\./);
  const verdicts = step(3);
  const changes = verdicts.indexOf("**CHANGES REQUESTED**");
  const ready = verdicts.indexOf("**READY FOR HUMAN REVIEW**");
  assert.ok(changes >= 0 && ready > changes);
  assert.match(verdicts.slice(changes, ready), /→ report_run: the round's step `review`, each criterion the reviewer named, the risks, and `state: "working"`\. When this verdict puts the unit at the cap \(step 4\), send nothing here: step 4's call carries all of it\./);
  assert.match(verdicts.slice(ready), /→ report_run: the round's step `review`, each criterion the reviewer named, the risks, and `state: "ready_for_review"`\./);
  assert.match(step(4), /→ report_run: one call with the round's step `review`, each criterion the reviewer named, the risks, a step `note` last saying the recurring objection, and `state: "waiting_on_person"`\./);
  assert.match(section(loop, "Step 4 — Summary"), /→ report_run: name each report that did not land, and why\./);
});

test("a criterion the reviewer fails is not_met with its line; one it verifies is met", () => {
  const text = section(loop, RUN);
  assert.match(text, /Each Must fix that names an acceptance criterion: `\{task: "<the criterion, as the reviewer returned it>", state: "not_met", evidence: "Review round <n>: <the reviewer's line>"\}`/);
  assert.match(text, /Each criterion the reviewer returns as verified: `\{task, state: "met", evidence: "Review round <n>: <the reviewer's line>"\}`, which is how a criterion an earlier round set to `not_met` goes back to `met`; the opening words say the evidence is the reviewer's, since it replaces the builder's/);
  assert.match(text, /`evidence` is at most 2,000 characters/);
  assert.match(text, /`matched: false` matched no task on the log: send that finding as a risk instead/);
});

test("a criterion returned with its log's ref in front goes on that log's ref, with the ref stripped", () => {
  const text = section(loop, RUN);
  // The form the reviewer returns in a fused cluster, as logbook:review gives it.
  assert.match(flat(review), /in a fused cluster put its log's ref first \(`criterion: LOG-NNN "<…>"`\)/);
  assert.match(text, /In a fused cluster the reviewer returns a criterion with its log's ref in front \(`criterion: LOG-NNN "<the criterion>"`\): sent with the ref in front it matches no task, so strip the ref, send the criterion alone as `task`, and send it on that log's `ref`\./);
  // Both states open with the round, so the evidence reads as the reviewer's.
  for (const state of ["not_met", "met"]) assert.ok(text.includes(`state: "${state}", evidence: "Review round <n>: <the reviewer's line>"`), state);
});

test("Should consider items, and Must fix items that name no criterion, go as risks, keeping the builder's", () => {
  const text = section(loop, RUN);
  assert.match(text, /each Should consider item and each Must fix that names no criterion, one string each, opening `Review: ` and cut to 500 characters/);
  // `risks` replaces the list: the builder's must survive, an earlier round's must not.
  assert.match(text, /`risks` replaces the stored list, and the builder's own risks are in it, so send the whole list/);
  // The stored list is read from the log's own run, just before the write.
  assert.match(text, /built from the log's own run just before the write: call `report_run` with that log's `ref` alone \(it reads the run and reports nothing\), take the `risks` in the reply, drop the entries that open `Review: ` \(an earlier round's\), then add this round's/);
  // One list for the unit: a shared run is read and written once, a run for each log gets the whole list.
  assert.match(text, /The round's risks are one list for the whole unit, never split by log: the reviewer returns them for the pull request, not for a log\./);
  assert.match(text, /Where a fused cluster's logs share one run, read it once and send the list once, on the first log's `ref`: a second call carrying one log's share would replace the list and wipe the rest\./);
  assert.match(text, /Where each log has its own run, read each run on its log's `ref` and send the round's whole list to each: one run's stored list is never sent to another\./);
  assert.match(text, /Never build on a list from an earlier reply/);
  assert.doesNotMatch(text, /the reply to this round's `subagent` step/);
  assert.match(text, /If the read did not land for a log, leave `risks` out of that log's call/);
  assert.match(text, /At most 50; the builder's come first\./);
  assert.match(text, /never send a list that would drop the builder's/);
});

test("a failed read of the stored risks is named in the summary, not lost silently", () => {
  assert.match(section(loop, RUN), /If the read did not land for a log, leave `risks` out of that log's call: never send a list that would drop the builder's\. The rest of the call still lands, so the round's Should consider items then reach no run: name the log and the round in the Step 4 summary, so they are not lost silently\./);
  assert.match(section(loop, "Step 4 — Summary"), /→ report_run: name each report that did not land, and why\. Name too each log and round whose risks were left out because the read of the stored list failed\./);
});

test("a fused cluster: a shared run is written once; with a run for each log, every run gets the review step", () => {
  const text = section(loop, RUN);
  // The two cases, as logbook:build names them, and how to tell them apart.
  assert.match(text, /A fused cluster's logs either share one run \(claimed in one `pull_items` call\) or have a run each \(claimed one `pull_item` at a time\)\./);
  assert.match(text, /The `run\.id` in a `report_run` reply says which \(the read under \*\*Risks\*\* returns it\): the same id for every log is one shared run\./);
  assert.match(text, /\*\*One shared run is written once:\*\* send the steps, the risks and the state on the first log's `ref` only, and on each other log's `ref` nothing but that log's criteria\./);
  assert.match(text, /\*\*A run for each log:\*\* every log's run gets the round's `review` step, and at the cap the `note` step, each on that log's own `ref` with that log's ref in the key, in one call with that log's criteria, the risks and the state, so no run changes state with no step saying why\./);
  assert.match(text, /The `subagent` step goes on the first log's `ref` only\./);
  // The old rule left every run but the first with a new state and no step.
  assert.doesNotMatch(text, /send the steps on the first log's `ref` only, and everything else/);
});

test("board.md names both skills that report into a run", () => {
  const shared = flat(readFileSync(join(SKILLS, "_shared", "board.md"), "utf8"));
  assert.match(shared, /`report_run` \(the run report `logbook:build` makes as it builds and `logbook:loop` makes after each review round, on servers that have it\) follows the same rule: pass `board` when `accepts_board` lists it\./);
});

test("on another board, report_run goes with board or under Writes not made", () => {
  const text = section(loop, RUN);
  assert.match(text, /pass `board` when `list_boards`' `accepts_board` lists `report_run`/);
  assert.match(text, /make no run report; add one entry under \*\*Writes not made\*\* with the verdict, the round, each criterion's state and evidence, and the risks \(not the steps\)/);
});

test("a failed report_run never fails or holds the loop", () => {
  const text = section(loop, RUN);
  assert.match(text, /\*\*A failed `report_run` never fails or holds the loop\.\*\*/);
  for (const code of ["no_open_run", "in_another_run", "validation_failed", "not_found", "conflict"]) assert.ok(text.includes(`\`${code}\``), code);
  assert.match(text, /On `validation_failed`, fix what the message names and send it once more\./);
  assert.match(text, /try once more at most \(the keys make that safe\), then carry on with the loop: never set `status=stuck` for it, hold a verdict, delay a fix round or stop the batch/);
  assert.match(text, /Say in the Step 4 summary which reports did not land and why\./);
});

test("the reviewer returns its verdict in a fixed block the orchestrator can report from", () => {
  const text = section(review, "The PR comment format", true, "Verdict rules\n");
  assert.match(flat(text), /Return the same verdict line to whoever dispatched you; the orchestrator routes on it\. Only when `logbook:loop` dispatched you \(an orchestrator handed you the round number\), return this block under it, so the orchestrator can record the round without reading the PR comment again\. A person who asked for the review directly gets the verdict as before, and no block:/);
  const block = text.slice(text.lastIndexOf("```\nVERDICT:"));
  for (const line of [
    "VERDICT: CHANGES REQUESTED   (or: READY FOR HUMAN REVIEW)",
    "ROUND: <n>",
    "PR: <num>",
    "MUST FIX: <count>",
    '- criterion: "<the acceptance criterion it fails>" | <the Must fix line, as posted>',
    "- criterion: none | <the Must fix line, as posted>",
    "SHOULD CONSIDER: <count>",
    "VERIFIED CRITERIA: <count>",
  ]) assert.ok(block.split("\n").includes(line), line);
  assert.match(flat(text), /Name a criterion word for word as the item's task checklist has it/);
  assert.match(flat(text), /The block is what you return, never what you post: the PR comment format above is unchanged\./);
});

test("the PR comment format is as it was", () => {
  const text = section(review, "The PR comment format", true, "Verdict rules\n");
  assert.ok(
    text.includes(
      [
        "```",
        "## Review — LOG-NNN — round <n>",
        "",
        "**Verdict: CHANGES REQUESTED**   (or: **READY FOR HUMAN REVIEW**)",
        "",
        "### Must fix (blocks readiness)",
        "- `path/to/file:42` — <what's wrong, why it matters, which gate/criterion it fails>",
        "",
        "### Should consider (non-blocking)",
        "- <smaller correctness/clarity/efficiency notes>",
        "",
        "### Verified ✓",
        "- <acceptance criteria / gates that pass — gives the builder and a human confidence>",
        "",
        "### Harness rules",
        "- Checked: #3, #12 · Broken: #9 (`path/to/file:42`)",
        "```",
      ].join("\n"),
    ),
  );
});

test("the reviewer still writes nothing to logbook, report_run included", () => {
  // The boundary, word for word as before.
  assert.ok(
    review.includes(
      "- **You do not write to logbook.** Read the item, post to GitHub, return your findings. Status changes, notes, and any spawned items are the orchestrator's writes — a reviewer editing the item it's judging is the same collapse of roles as fixing the code.",
    ),
  );
  assert.match(flat(review), /You record none of it on the log yourself, whatever tools your session lists \(`report_run` included\): see Boundaries\./);
  // Nowhere does the review skill tell the reviewer to call it.
  assert.equal(review.split("report_run").length - 1, 1);
});
