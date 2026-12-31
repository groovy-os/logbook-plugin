// Who calls a log's run ready for review, and when, for every way a builder is started
// (ready.mjs, by hand) against a real Logbook (recorded-ready.json) and the pages. A run
// that nobody calls ready is held as gone quiet an hour later, reviewed or not; one that is
// called ready before its review counts as finished.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ENDS, nameOf, reports, WAYS, WRONG } from "./ready.mjs";

const SKILLS = fileURLToPath(new URL("../../../", import.meta.url));
const skill = (path) => readFileSync(`${SKILLS}${path}`, "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const recorded = JSON.parse(readFileSync(new URL("./recorded-ready.json", import.meta.url), "utf8"));
const section = (text, heading) => {
  const at = text.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `there is a section "${heading}"`);
  const end = text.indexOf("\n## ", at + 1);
  return flat(text.slice(at, end < 0 ? undefined : end));
};

const shared = skill("_shared/run-session.md");
const HOW = "How a review is told, and who calls the run ready";
const how = section(shared, HOW);
const dispatching = section(shared, "Dispatching a builder or a reviewer (in any skill, or in none)");

/** What the report was that first made the run ready, in the table's words. */
function saidBy(w, what) {
  const auto = w.way.startsWith("autopilot");
  if (what.review?.verdict === "pass") return auto ? "the pass, which autopilot sends in its last stage" : "the pass";
  if (what.steps?.[0].kind === "pr_opened") return "the builder, when its pull request opens";
  if (what.steps?.[0].key === "LOG-1:note:unreviewed") return "whoever was to record it";
  return auto && what.summary ? "autopilot, in its last stage" : JSON.stringify(what);
}

describe("each way a builder is started: who says ready, and what the queue makes of it", () => {
  test("both have the same ways and endings", () => {
    assert.deepEqual(Object.keys(recorded.ways), WAYS.map(nameOf));
    assert.equal(new Set(WAYS.map(nameOf)).size, WAYS.length);
    for (const v of Object.values(recorded.ways)) assert.deepEqual(Object.keys(v), Object.keys(ENDS));
  });
  for (const w of WAYS) for (const [end, ends] of Object.entries(ENDS)) test(`${nameOf(w)}: ${end}`, () => {
    const { rows, later } = recorded.ways[nameOf(w)][end];
    const sent = reports(w, ends);
    assert.deepEqual(rows.map((r) => r.who), sent.map(([who]) => who), "recorded with these reports");
    for (const [i, [, what]] of sent.entries()) if (what.state && !rows[i].error) assert.equal(rows[i].state, what.state, `report ${i}: the state it was recorded with`);
    // only a dispatcher that can't get on the run is ever refused
    assert.deepEqual([...new Set(rows.filter((r) => r.error).map((r) => r.who))], w.join === "refused" ? ["lead"] : []);
    const first = rows.findIndex((r) => r.state === "ready_for_review");
    const unreviewed = ends[0] === "none";
    if (unreviewed && w.way.startsWith("autopilot")) {
      // it never says ready without a review: a person has the log
      assert.deepEqual([first, rows.at(-1).state, later], [-1, "waiting_on_person", "held quiet"]);
      return;
    }
    assert.equal(saidBy(w, sent[first][1]), unreviewed && w.as === "verdict" ? "whoever was to record it" : w.says);
    // finished from then on, and not a moment sooner
    assert.deepEqual([...new Set(rows.slice(0, first).map((r) => r.queue))].filter((q) => q !== "running"), []);
    assert.deepEqual([...new Set(rows.slice(first).map((r) => r.queue)), later], ["done", "done"]);
    // and where a verdict is recorded, no queue takes the log before its review has passed
    if (w.as === "verdict" && !unreviewed) assert.equal(sent[first][1].review?.verdict, "pass");
  });
  test("told that the pass says it where none will be recorded, a log that passed is held as gone quiet", () => {
    assert.deepEqual(Object.keys(recorded.wrong), WRONG.map(nameOf));
    for (const w of WRONG) {
      const { rows, later } = recorded.wrong[nameOf(w)]["READY at once"];
      assert.deepEqual([rows.some((r) => r.state === "ready_for_review"), later], w.as === "step" ? [true, "done"] : [false, "held quiet"], nameOf(w));
    }
    assert.ok(WRONG.some((w) => w.as === null));
  });
});

describe("the rule is in one place, and these are its conditions", () => {
  test("a verdict needs the server's `review` with `commit`, and a session id; the queue is why it matters", () => {
    assert.ok(how.includes("**As a verdict** (`review-report.md`, beside this file): `report_run`'s schema has `review`, with `commit` among its fields, **and** you have a session id."));
    assert.ok(how.includes("**As a step** (`review-step.md`): in every other case, on an older server or without a session id. Then nothing of the other page but \"Criteria\" is yours, and you mention verdicts nowhere."));
    assert.ok(how.includes("Each review is told once, in one form"));
    assert.ok(how.includes("A queue takes `ready_for_review` as finished, for good."));
    const rows = [...shared.matchAll(/^\| (will be recorded.*?|is told as a step.*?) \| (.+?) \|$/gm)].map((m) => m.slice(1));
    assert.deepEqual(rows, [
      ["will be recorded as a verdict", "the pass, by itself. Until then the run stays `working`"],
      ["is told as a step, or not at all, or nobody reviews it", "the builder, when the pull request opens, as before there were verdicts"],
    ]);
    assert.ok(how.includes("then whoever was to record it says `ready_for_review`, with a step `note` that nobody reviewed it (if your own id is refused, under the one you gave the builder)."));
    assert.ok(how.includes("`logbook:autopilot` alone differs, in both forms: it says ready in its last stage, and never without a review."));
  });
  test("whoever dispatches says one of two things, and only a dispatcher who can be on the run promises a pass", () => {
    assert.ok(dispatching.includes("**Tell a builder who calls its run ready,** whenever you have its pull request reviewed. Only you know how the review will be told, so say one of two things:"));
    assert.ok(dispatching.includes("**\"I have it reviewed, so start no reviewer. The pass calls the run ready: report `working` when the pull request opens.\"** Only when you will record a verdict: that is your form (\"How a review is told, and who calls the run ready\"), and you claimed the log or the schema has `role`, so you can be on its run."));
    assert.ok(dispatching.includes("**\"I have it reviewed, so start no reviewer. Call the run ready when the pull request opens.\"** In every other case."));
    assert.ok(dispatching.includes("When you don't have it reviewed, say neither: the builder's own skill decides."));
    // the table is those sentences, case by case
    for (const w of WAYS) {
      const recordsIt = w.review && w.session;
      const dispatched = ["loop", "by hand"].includes(w.way);
      const promised = recordsIt && (w.way === "loop" || w.role);
      assert.equal(w.told, dispatched ? (promised ? "pass" : "you") : null, nameOf(w));
      if (dispatched) assert.equal(w.says, promised ? "the pass" : "the builder, when its pull request opens", nameOf(w));
      assert.equal(w.as === "verdict", Boolean(dispatched ? promised : recordsIt), nameOf(w));
    }
  });
  test("a join that did not land: the verdict joins, and where that is refused it goes out under the builder's id", () => {
    assert.ok(dispatching.includes("**A verdict goes out even when your join did not land:** with your role on it, it joins. When you could make no join call (no `role` in the schema, or no session id), and when you tell reviews as a step and the join did not land, leave the review out as well"));
    assert.ok(flat(skill("_shared/review-report.md")).includes("**You dispatched the builder too, and your verdict won't land under your own id** (another refusal, or no answer twice): send it, and all you still report on this log, under the id you gave the builder, without a role, as it would for a reviewer of its own. The builder waits for the pass, so nobody else calls the run ready."));
  });
  test("a builder does what its dispatch says, and decides for itself when it says nothing", () => {
    assert.ok(flat(skill("build/SKILL.md")).includes(`**Once the pull request is open:** what your dispatch says about it. When it says nothing: \`working\` if you start the reviewer yourself and its review will be recorded as a verdict (\`../_shared/run-session.md\`, "${HOW}"), else \`ready_for_review\`.`));
  });
  test("each page that starts a builder has it told, and none has a rule of its own", () => {
    const loop = flat(skill("loop/SKILL.md"));
    assert.ok(loop.includes("**Each builder gets a session id of its own,** and is told who calls its run ready, as the same section says"));
    assert.ok(loop.includes("say there that you are on each log's run and build nothing, and who calls the run ready (\"Each builder gets a session id of its own\")."));
    assert.ok(flat(skill("dispatch/SKILL.md")).includes("**When you have its pull request reviewed, tell it too who calls the run ready:** one of the shared section's two sentences, by its condition."));
    for (const file of ["loop/SKILL.md", "dispatch/SKILL.md", "review/SKILL.md"]) assert.doesNotMatch(skill(file), /`?ready_for_review`?|call the run ready itself/, file);
    // nobody else says a word about it: these are the pages an agent reads it in
    const pages = readdirSync(SKILLS, { recursive: true }).filter((f) => f.endsWith(".md") && /ready_for_review|calls? (the|its) run ready/.test(skill(f))).sort();
    assert.deepEqual(pages, ["_shared/review-report.md", "_shared/review-step.md", "_shared/run-session.md", "autopilot/SKILL.md", "autopilot/references/code-to-pull-request.md", "build/SKILL.md", "dispatch/SKILL.md", "loop/SKILL.md", "review/SKILL.md"]);
  });
  test("autopilot: a READY told as a step goes out at once with `working`, a recorded one in package; without a session id nothing ends", () => {
    const text = flat(skill("autopilot/references/code-to-pull-request.md"));
    assert.ok(text.includes("As a verdict: CHANGES REQUESTED at once, before 2; READY only in package. As a step: either one at once, before 2, with `state: \"working\"`; package says ready."));
    assert.ok(text.includes("**After a READY that you record as a verdict, send the pass now,** in a call of its own. It lets go of the log, so nothing may be left to fix. One told as a step was sent in review: send nothing here."));
    assert.ok(flat(skill("autopilot/SKILL.md")).includes("one last report with `session_ended: true`, and no report or claim after it.** Another would take the mark back, and the next session would take you for one still at work. No session id: no `session_ended`, or the report is refused."));
  });
});

test("a builder reads run-session.md down to the hooks, and its own page has what it leaves out", () => {
  const text = skill("build/SKILL.md");
  const [, command] = text.match(/That file is yours down to "What the plugin's hooks send on their own" \(`([^`]+) <the file>`\): the rest is for whoever dispatches or takes a role\./);
  const part = execFileSync("sh", ["-c", `${command} "${SKILLS}_shared/run-session.md"`], { encoding: "utf8" });
  assert.deepEqual([...part.matchAll(/^## (.+)$/gm)].map((m) => m[1]), ["Send only what the schema takes", "Which session id", "Where you work", HOW]);
  // a role, the hooks and a reviewer of its own are in build itself
  for (const words of ["send `role: \"contributor\"` in your first report after the claim", "**What the plugin's hooks do beside you.**", "You claimed the log and build it, so you are on its run already and join it in no other part"]) assert.ok(flat(text).includes(words), words);
});

test("a reviewer whom a person asked reads only its own part of the shared pages, and all of it", () => {
  const text = skill("review/SKILL.md");
  const [, commands] = text.match(/\*\*Read only what is yours\*\*[\s\S]*?```bash\n([\s\S]*?)```/);
  const [session, report] = commands.trim().split("\n").map((c) => execFileSync("sh", ["-c", c.trim().replace("<skill dir>/", `${SKILLS}review/`)], { encoding: "utf8" }));
  const heads = (t) => [...t.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(heads(session), ["Send only what the schema takes", "Which session id", "Where you work", HOW, "What the plugin's hooks send on their own"]);
  assert.match(session.trimEnd().split("\n").at(-1), /^## What the plugin's hooks/, "it stops at that heading");
  assert.deepEqual(heads(report), ["The verdict", "Criteria"]);
  for (const words of ["Never call it proof", "**No answer, or a timeout:**", "**`round_closed`:**", "**`no_such_round`:**"]) assert.ok(report.includes(words), words);
  assert.ok(flat(text).includes("Tell the person what the reply to a verdict says, and do none of it: `opened` is the next round, `to_person` that three reviews in a row failed and a person has the log now."));
});
