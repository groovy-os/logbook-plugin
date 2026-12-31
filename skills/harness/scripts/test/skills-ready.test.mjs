// Who calls a log's run ready for review, and what a queue makes of it: every way a builder is
// started, times the last word on the run, times how the next review ends (ready.mjs, by hand)
// against a real Logbook (recorded-ready.json) and the pages. A queue takes "ready" as finished,
// so on refused work nobody may say it; and a run that nobody calls ready is held as gone quiet
// an hour later, reviewed or not.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AUTOPILOT, BUILDER, cellOf, cellsOf, CELLS, LAST, nameOf, NEXT, reports, stepCellOf, WAYS, WRONG, wrongName } from "./ready.mjs";
import { PLACES } from "../../../project/scripts/project-rules.mjs";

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

/** Who said it, in the table's words, by the report that first made the run ready. */
function saidBy(what) {
  if (what.review?.verdict === "pass") return "the pass";
  if (what.steps?.[0].kind === "pr_opened") return BUILDER;
  if (what.steps?.[0].key === "LOG-1:note:unreviewed") return "whoever was to record it, with a note that nobody reviewed it";
  return what.summary ? AUTOPILOT : JSON.stringify(what);
}
/** A recorded play: who reported, the state or the refusal that came back, and where the queue then had the log. */
const played = (line) => {
  const parts = line.split(" > ");
  const later = parts.pop();
  return { later, rows: parts.map((x) => { const [, who, , state, queue] = x.match(/^(lead|builder|driver|direct|helper-1)?( ?)([a-z_]*)\/(.+)$/) ?? [null, "press", "", "", x.split("/")[1]]; return { who, state, queue }; }) };
};
const isError = (state) => !["working", "waiting_on_person", "ready_for_review", ""].includes(state);

describe("last word on the run, times how the next review ends: who says ready, and what the queue makes of it", () => {
  test("the recording has every cell of every way, and no other", () => {
    assert.deepEqual(Object.keys(recorded.ways), WAYS.map(nameOf));
    assert.equal(new Set(WAYS.map(nameOf)).size, WAYS.length);
    for (const w of WAYS) assert.deepEqual(Object.keys(recorded.ways[nameOf(w)]), cellsOf(w).map((c) => c.join(" | ")), nameOf(w));
    for (const w of WAYS.filter((x) => x.as === "verdict")) assert.equal(cellsOf(w).length, LAST.length * NEXT.length);
  });
  for (const w of WAYS) for (const [last, next] of cellsOf(w)) test(`${nameOf(w)}: ${last}; then ${next}`, () => {
    const { rows, later } = played(recorded.ways[nameOf(w)][`${last} | ${next}`]);
    const sent = reports(w, last, next);
    assert.deepEqual(rows.map((r) => r.who), sent.map(([who]) => who), "recorded with these reports");
    // each landed with the state it carried, but for the refusals that the table is about
    for (const [i, [who, what]] of sent.entries()) {
      const { state } = rows[i];
      const long = what.review?.advice?.[0].length > 500;
      const over = next === NEXT[5] && i === sent.length - 1 && last !== "a pass";
      if (who === "lead" && w.join === "refused") assert.ok(isError(state), `report ${i}: no place on the run`);
      else if (long || over) assert.equal(state, long ? "validation_failed" : "round_closed", `report ${i}`);
      else if (what.state) assert.equal(state, what.state, `report ${i}`);
      else assert.ok(!isError(state), `report ${i}: ${state}`);
    }
    const [says, queue] = w.as === "verdict" ? cellOf(w, last, next) : stepCellOf(w, next);
    const from = sent.findLastIndex(([who]) => who === "press") + 1;
    const first = rows.findIndex((r, i) => i >= from && r.state === "ready_for_review" && !(sent[i][1].review?.verdict === "changes_requested"));
    if (says.startsWith("nobody")) {
      assert.equal(first, -1, `said by ${first < 0 ? "" : saidBy(sent[first][1])}`);
      // stopped: a person is waited for, with what is unresolved, and no session of theirs is left on the run
      const mine = sent.slice(from).filter(([who]) => ["lead", "builder"].includes(who));
      const words = mine.findLast(([, what]) => what.state)?.[1];
      assert.equal(words.state, says === "nobody" ? "working" : "waiting_on_person");
      if (says !== "nobody") {
        assert.match(words.steps[0].key, /:stuck\d$/);
        if (w.session) for (const who of new Set(mine.map(([x]) => x))) assert.ok(mine.findLast(([x]) => x === who)[1].session_ended, `${who} has ended`);
      }
    } else assert.equal(saidBy(sent[first][1]), says);
    assert.deepEqual([rows.at(-1).queue, later], [queue, queue === "running" ? "held quiet" : queue]);
    // what a project's driver makes of that: built, and only then
    assert.equal(PLACES[later], queue === "done" ? "review" : "stuck");
    if (w.as !== "verdict") return;
    // the heart of it: from a refusal or a send back on, no queue takes the log until a review passed
    let asked = false;
    let isOut = false;
    for (const [i, [who, what]] of sent.entries()) {
      if (who === "press") [asked, isOut] = [true, false];
      if (what.review && !isError(rows[i].state)) asked = what.review.verdict === "changes_requested";
      if (asked && !isOut) assert.notEqual(rows[i].queue, "done", `report ${i}`);
      isOut ||= rows[i].queue === "done";
    }
    if (asked && !isOut) assert.notEqual(later, "done");
  });
  test("a log counts as finished without a pass only where nobody ever asked for changes", () => {
    for (const [last, row] of Object.entries(CELLS)) for (const [i, [says, queue]] of row.entries()) if (queue === "done" && says !== "the pass") assert.deepEqual([last, NEXT[i]], ["nothing", "nobody to be had"]);
  });
});

describe("what the pages must not say, and what comes of it", () => {
  const ends = (x) => { const { rows, later } = played(recorded.wrong[wrongName(x)]); return [rows.some((r) => r.state === "ready_for_review"), rows.at(-1).queue, later]; };
  test("each was played", () => assert.deepEqual(Object.keys(recorded.wrong), WRONG.map(wrongName)));
  test("told that the pass says it where none will be recorded, a log that passed is held as gone quiet", () => {
    const told = WRONG.filter((x) => x[3] === "told");
    for (const x of told) assert.deepEqual(ends(x), x[0].as === "step" ? [true, "done", "done"] : [false, "running", "held quiet"], wrongName(x));
    assert.ok(told.some((x) => x[0].as === null));
  });
  test("ready with a note that nobody reviewed it, on refused work: after a send back it counts as finished", () => {
    for (const x of WRONG.filter((y) => y[3] === "ready")) assert.deepEqual(ends(x).slice(1), x[1] === "changes requested" ? ["running", "held quiet"] : ["done", "done"], wrongName(x));
  });
  test("a verdict on a round that is over, sent for the one that is open: finished, though the last review refused it", () => {
    for (const x of WRONG.filter((y) => y[3] === "again")) assert.deepEqual(ends(x), [true, "done", "done"], wrongName(x));
  });
  test("autopilot's last report after a person's send back closed the round it passed: finished, and nobody did what they asked", () => {
    const { rows, later } = played(recorded.wrong[wrongName(WRONG.find((x) => x[3] === "package"))]);
    assert.deepEqual(rows.slice(-3).map((r) => [r.who, r.state, r.queue]), [["press", "", "waiting"], ["builder", "round_closed", "running"], ["builder", "ready_for_review", "done"]]);
    assert.equal(later, "done");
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
      ["will be recorded as a verdict", "the pass. Until then the run stays `working`"],
      ["is told as a step, or not at all, or nobody reviews it", "the builder, when the pull request opens, as before verdicts"],
    ]);
  });
  test("no verdict comes: ready only where nobody ever asked for changes, and else everybody stops", () => {
    assert.ok(how.includes("**A verdict was to come, and none does** (no reviewer can be started, or two didn't come back): - **No reviewer ever asked for changes, and nobody sent the log back** (no reply has `run.round`): whoever was to record it says `ready_for_review`, with a step `note` that nobody reviewed it. - **Else never:** a queue would take refused work as finished. Stop, by \"Stopping\" in `review-report.md`. `logbook:autopilot` says ready only in its last stage, in both forms, and never without a review."));
    const report = flat(skill("_shared/review-report.md"));
    assert.ok(report.includes("when you are stuck, when nobody reviews the fix, or with a part left for a person** (after a pass too): with `state: \"waiting_on_person\"`."));
    assert.ok(flat(skill("loop/SKILL.md")).includes("**No verdict** (no reviewer can be started, or two didn't come back) → say in the summary what nobody reviewed, and move on. → report_run: only for a verdict, `../_shared/run-session.md`, \"A verdict was to come, and none does\": after a refusal or a send back you stop the unit."));
    assert.ok(flat(skill("autopilot/references/code-to-pull-request.md")).includes("no verdict came back: start one new reviewer. Still none, or no way to start an agent: report `review` failed, say in the pull request that nobody reviewed it, and stop."));
  });
  test("whoever dispatches says one of two things, and only a dispatcher who can be on the run promises a pass", () => {
    assert.ok(dispatching.includes("**Tell a builder who calls its run ready,** whenever you have its pull request reviewed. Only you know how the review will be told, so say one of two things:"));
    assert.ok(dispatching.includes("**\"I have it reviewed, so start no reviewer. The pass calls the run ready: report `working` when the pull request opens.\"** Only when you will record a verdict: that is your form (\"How a review is told, and who calls the run ready\"), and you claimed the log or the schema has `role`, so you can be on its run."));
    assert.ok(dispatching.includes("**\"I have it reviewed, so start no reviewer. Call the run ready when the pull request opens.\"** In every other case."));
    assert.ok(dispatching.includes("When you don't have it reviewed, say neither: the builder's own skill decides."));
    // the ways are those sentences, case by case
    for (const w of WAYS) {
      const recordsIt = w.review && w.session;
      const dispatched = ["loop", "by hand"].includes(w.way);
      const promised = recordsIt && (w.way === "loop" || w.role);
      assert.equal(w.told, dispatched ? (promised ? "pass" : "you") : null, nameOf(w));
      assert.equal(w.as === "verdict", Boolean(dispatched ? promised : recordsIt), nameOf(w));
    }
  });
  test("a join that did not land: the verdict joins, and where that is refused it goes out under the builder's id", () => {
    assert.ok(dispatching.includes("**A verdict goes out even when your join did not land:** with your role on it, it joins. When you could make no join call (no `role` in the schema, or no session id), and when you tell reviews as a step and the join did not land, leave the review out as well"));
    assert.ok(flat(skill("_shared/review-report.md")).includes("**You dispatched the builder too, and a report won't land under your own id** (the run takes no more sessions, another refusal not named above, or no answer twice): send it, and all you still report on this log, under the id you gave the builder, without a role. The builder waits for the pass, so nobody else calls the run ready."));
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
    // build says it in one place, and only under its own conditions
    assert.equal(skill("build/SKILL.md").split("ready_for_review").length, 2);
    // nobody else says a word about it: these are the pages an agent reads it in
    const pages = readdirSync(SKILLS, { recursive: true }).filter((f) => f.endsWith(".md") && /ready_for_review|calls? (the|its) run ready/.test(skill(f))).sort();
    assert.deepEqual(pages, ["_shared/review-report.md", "_shared/review-step.md", "_shared/run-session.md", "autopilot/SKILL.md", "autopilot/references/code-to-pull-request.md", "build/SKILL.md", "dispatch/SKILL.md", "loop/SKILL.md", "review/SKILL.md"]);
  });
  test("autopilot: a READY told as a step goes out at once with `working`, a recorded one in package; without a session id nothing ends", () => {
    const text = flat(skill("autopilot/references/code-to-pull-request.md"));
    assert.ok(text.includes("As a verdict: CHANGES REQUESTED at once, before 2; READY only in package. As a step: either one at once, before 2, with `state: \"working\"`; package says ready."));
    assert.ok(text.includes("**After a READY that you record as a verdict, send the pass now:** it lets go of the log, so nothing may be left to fix. **Refused with `round_closed`, nothing is ready:** do what `run.round` asks, then go back to review. (Told as a step, it went out there already.)"));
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
  assert.deepEqual(heads(report), ["The verdict", "Criteria", "A fused cluster"]);
  for (const words of ["Never call it proof", "**No answer, or a timeout:**", "**`round_closed`:**", "**`no_such_round`:**"]) assert.ok(report.includes(words), words);
  assert.ok(flat(text).includes("Tell the person what the reply to a verdict says, and do none of it: `opened` is the next round, `to_person` that three reviews in a row failed and a person has the log now."));
});
