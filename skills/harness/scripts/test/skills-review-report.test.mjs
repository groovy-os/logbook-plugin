// How a review reaches the log's run: skills/_shared/review-report.md as a verdict, and
// review-step.md as a step. run-session.md says which; loop, build, autopilot, review and
// dispatch point there. verdicts.mjs is what each verdict
// does, by hand; recorded-verdicts.json is the same on a real Logbook, with the schema of
// the tool that answered.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { CASES, COMMIT, TRAPS } from "./verdicts.mjs";
import { REVIEW_CAP } from "../../../autopilot/scripts/autopilot-rules.mjs";
import { LIMITS } from "../../../project/scripts/project-rules.mjs";

const skill = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const page = skill("_shared/review-report.md");
const step = skill("_shared/review-step.md");
const form = skill("_shared/run-session.md");
const { schema, cases } = JSON.parse(readFileSync(new URL("./recorded-verdicts.json", import.meta.url), "utf8"));
const section = (heading) => {
  const at = page.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `the page has "${heading}"`);
  const end = page.indexOf("\n## ", at + 1);
  return page.slice(at, end < 0 ? undefined : end);
};
const says = (heading, sentence) => assert.ok(flat(section(heading)).includes(sentence), `"${heading}" says: ${sentence}`);
const isReview = (what) => Boolean(what.review);

/** What the page's table "What follows" makes of an answer. */
function next(answer, sent) {
  if (answer.error) return `refused ${answer.error}`;
  if (!isReview(sent)) return "";
  const { opened, to_person, recorded } = answer.review;
  if (opened) return "fix";
  if (to_person) return "stop";
  if (sent.review.verdict === "pass") return "done";
  assert.equal(recorded, "unchanged");
  return answer.round > sent.review.round ? "fix" : "stop";
}

describe("each verdict, and what follows: the table, a real Logbook and the page agree", () => {
  test("both have the same cases", () => assert.deepEqual(Object.keys(cases), [...CASES, ...TRAPS].map((c) => c.name)));
  for (const c of [...CASES, ...TRAPS]) test(c.name, () => {
    const { rows } = cases[c.name];
    assert.equal(rows.length, c.does.length);
    for (const [i, [who, what, then]] of c.does.entries()) {
      if (!then) assert.equal(rows[i].press, who);
      else assert.deepEqual([next(rows[i], what), ...rows[i].run, rows[i].queue, rows[i].mac], then, `${who}: ${JSON.stringify(what).slice(0, 90)}`);
    }
  });
  test("the page's table has each of those answers, with what to do", () => {
    const rows = [...section("What follows").matchAll(/^\| (.+?) \| (.+?) \|$/gm)].slice(1).map((m) => [m[1], /^(fix it|\*\*stop:\*\*|done|it had arrived before)/.exec(m[2])?.[0]]);
    assert.deepEqual(rows, [["`opened`", "fix it"], ["`to_person: true`", "**stop:**"], ["neither, after a pass", "done"], ['`recorded: "unchanged"`, for changes requested', "it had arrived before"]]);
    says("What follows", "a `round` in the reply above the one you reviewed means `opened`, the same one means `to_person`");
    for (const code of ["round_closed", "no_such_round"]) assert.ok(section("The verdict").includes(`**\`${code}\`:**`) && CASES.some((c) => JSON.stringify(c.does).includes(`refused ${code}`)), code);
    says("The verdict", "**No answer, or a timeout:** send the same call again, word for word. It is kept once.");
  });
});

describe("what must hold wherever the page is followed", () => {
  for (const c of CASES) test(c.name, () => {
    const { rows, lines } = cases[c.name];
    const ended = new Set();
    let refused = false;
    let told = 0;
    for (const [i, [who, what, then]] of c.does.entries()) {
      if (!then) {
        [refused] = [false, ended.clear()];
        continue;
      }
      const { queue } = rows[i];
      if (what.session_ended) ended.add(who);
      if (isReview(what) && !rows[i].error) {
        refused = what.review.verdict === "changes_requested";
        if (rows[i].review.recorded === "new") told += 1;
      }
      // the heart of it: a log whose last review asked for changes is never finished
      if (refused) assert.notEqual(queue, "done", `step ${i}`);
      // whoever is told to fix it still has it, and is never told to stop meanwhile
      if (then[0] === "fix") assert.deepEqual([queue, rows[i].run[0]], ["running", "working"], `step ${i}`);
      // and once all of them have stopped, a person has it
      if (refused && ended.size === (c.lead ? 2 : 1)) assert.equal(queue, "held review_failed", `step ${i}`);
    }
    // each review is told once
    assert.equal(lines.length, told, lines.join("\n"));
    assert.equal(new Set(lines).size, told);
  });
  test("a call with a verdict has nothing beside it but the criteria, and `working` where a watched batch goes on", () => {
    for (const c of CASES) for (const [, what, then] of c.does) {
      if (!then || !isReview(what)) continue;
      assert.deepEqual(Object.keys(what).filter((k) => !["review", "state"].includes(k)), []);
      if (what.state) assert.ok(what.state === "working" && what.review.round >= 3 && what.review.verdict === "changes_requested", c.name);
    }
    says("The verdict", "**Nothing else goes in this call:** no `state`, no `review` step, no `risks`.");
    says("What follows", "**Going on after the third** is only for a batch started with `--max-rounds` above 3: from the third failed review on, each one that you will fix carries `state: \"working\"` in the same call.");
  });
  test("each trap is one that the page forbids, in these words", () => {
    for (const t of TRAPS) assert.ok(flat(page + form).includes(t.says), t.name);
    // what comes of them, so that a sentence is not taken out for being strict
    const last = (name) => cases[name].rows.at(-1);
    for (const name of [TRAPS[0].name, TRAPS[1].name]) assert.deepEqual([last(name).queue, last(name).wont_build], ["done", "not_ready"], name);
    assert.equal(last(TRAPS[3].name).queue, "running");
  });
});

describe("the call the page shows", () => {
  const call = JSON.parse(page.match(/```json\n([\s\S]*?)\n```/)[1]);
  const { properties: fields, required } = schema;
  test("is one the tool takes", () => {
    assert.deepEqual(Object.keys(call), ["ref", "review", "criteria"]);
    assert.deepEqual(Object.keys(call.review), Object.keys(fields), "every field, in the schema's order");
    for (const k of required) assert.ok(k in call.review, k);
    assert.ok(fields.verdict.enum.includes(call.review.verdict));
    assert.match(call.review.commit, /^[0-9a-f]{40}$/);
    assert.equal(call.review.commit, COMMIT);
  });
  test("and the limits are the tool's own", () => {
    const text = flat(section("The verdict"));
    const [, characters] = fields.summary.description.match(/at most (\d+) characters/);
    assert.ok(text.includes(`\`summary\`: what it found, opening \`From the reviewer of PR #<num>: \`. At most ${Number(characters).toLocaleString("en-US")} characters.`));
    for (const k of ["required_changes", "advice"]) {
      const [, many, long] = fields[k].description.match(/at most (\d+), each at most (\d+) characters/);
      assert.match(text, new RegExp(`\`${k}\`: [^\`]*At most ${many}\\.`));
      assert.ok(text.includes(`A line may have ${long} characters. A call over any limit is refused whole (\`validation_failed\`): cut a line at its end, or make the last of too many \`<n> more in the pull request's comment\`, and send it again.`));
    }
    assert.ok(call.review.summary.startsWith("From the reviewer of PR #34: "));
  });
});

test("as a step it is told as it always was", () => {
  // when it is, and who then calls the run ready: skills-ready.test.mjs
  const rows = [...step.matchAll(/^\| (CHANGES REQUESTED|READY FOR HUMAN REVIEW) \| (.+?) \| (.+?) \|$/gm)].map((m) => m.slice(1));
  assert.deepEqual(rows, [
    ["CHANGES REQUESTED", "`Review round <n> of PR #<PR number>: CHANGES REQUESTED, <k> blocking findings. First: <the first Must fix line>`", "`working`"],
    ["READY FOR HUMAN REVIEW", "`Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW, 0 blocking findings.`", "`ready_for_review` (`logbook:autopilot`: `working`)"],
  ]);
  for (const words of [
    "One call, when the reviewer returns: a step of kind `review`, the `state`, the criteria (as the section \"Criteria\" of `review-report.md` says) and the risks.",
    "**The key** is `<ref>:review:pr<PR number>:round<n>`.",
    "one reads `1 blocking finding`",
    "at most 300 characters: cut the quoted finding, never the verdict, the round or the count.",
    // a reviewer whom a person asked sends `working`, whatever came before
    "**You dispatched the reviewer: stop after three failed reviews,** or at your limit. The same call then has `state: \"waiting_on_person\"` in place of `working`, and a step `note` last in its `steps` that says what is unresolved (key `<ref>:note:pr<PR number>:stuck`), so it is the newest. That is the whole stop, without `session_ended`; only `logbook:autopilot` then ends as its page says.",
    "opening `Review: `, cut to 500 characters. `risks` replaces the stored list and the builder's own are in it, so read them just before: call `report_run` with that log's `ref` and who is reporting, and nothing else, take the `risks` in the reply, drop those that open `Review: ` (an earlier round's), and add this round's. At most 50; the builder's come first. If the read did not land, leave `risks` out: never send a list that would drop the builder's.",
    "one shared run gets the step, the risks and the state once, on the first log's `ref`: a second list would replace the first.",
  ]) assert.ok(flat(step).includes(words), words);
  // a session reads one of the two pages, so neither tells the other's form
  assert.doesNotMatch(step, /required_changes|to_person|`opened`/);
  assert.doesNotMatch(page, /Review round <n> of PR|\| `ready_for_review` \|/);
});

test("all that must change is in the verdict, for it is what the next builder is handed", () => {
  says("The verdict", "`required_changes`: **every** Must fix line, those that name a criterion too: the next builder is handed this list. At most 20. None with a pass.");
  assert.match(schema.properties.required_changes.description, /What must change, one item each/);
});

test("a fused cluster: a shared run gets the verdict once, a run of its own gets all of it", () => {
  says("A fused cluster", "Logs that share one run (`run.id` in a reply says so) get the verdict once, on the first log's `ref`; on each other log's `ref` send only its criteria. Where each log has its own run, every log's `ref` gets the same verdict, the stop and its own criteria, each with that run's own round: read it, with the `ref`, who is reporting and nothing else, before the review.");
});

test("the criteria go the same way in both forms", () => {
  says("Criteria", '`{task: "<the criterion, as the reviewer returned it>", state: "not_met", evidence: "Review round <n>: <the reviewer\'s line>"}`');
  says("Criteria", '`{task, state: "met", evidence: "Review round <n>: <the reviewer\'s line>"}`, which is how one that an earlier round set to `not_met` goes back to `met`. The opening words say whose evidence it is, since it replaces the builder\'s.');
  says("Criteria", '(`criterion: LOG-NNN "<the criterion>"`): strip the ref, and send the criterion on that log\'s `ref`.');
  says("Criteria", "`matched: false` matched no task: as a verdict it is among the required changes already; as a step, send it as a risk.");
});

test("the round is the run's own from when the reviewer started, and the commit is the reviewer's word", () => {
  says("The verdict", "keep the `round` in the reply to what you report then, your step `subagent` or your join (1 when it has none). That is the run's round, and the verdict's, whatever number the reviewer's comment carries.");
  // a verdict on work that is over, sent for the round that is open, would finish it: skills-ready.test.mjs plays it
  says("The verdict", "**`round_closed`:** the log was sent back, or reviewed, while the reviewer read. The verdict is about work that is over: never send it for another round. `run.round` says what is asked now.");
  says("The verdict", "`commit`: the block's `COMMIT:` line. Without one, leave it out; never put in one you looked up yourself.");
  const block = skill("review/SKILL.md").match(/```\nVERDICT:[\s\S]*?```/)[0].split("\n");
  assert.ok(block.includes("COMMIT: <the full id of the commit you read>"));
  assert.match(skill("review/SKILL.md"), /gh pr view <num> --json title,body,files,baseRefName,headRefOid` .*Keep `headRefOid`, the commit you read\. Ask for it once more just before you post: when it moved, read what came in between, and keep the new one\./);
});

test("a stop: after the third with no state, before it with one, and for every agent of theirs on the log", () => {
  says("Stopping", "**after `to_person`: with no `state`.**");
  says("Stopping", "(after a pass too): with `state: \"waiting_on_person\"`.");
  says("Stopping", "**The queue lets go of a stopped log only when every agent of yours on it has ended.** Send `report_run(ref, session: <id>, session_ended: true)` for the id you gave the builder too, once it has returned, and for your own when your reports go out under the builder's.");
});

test("the number of failed reviews is one: Logbook's, the loop's, autopilot's and the project driver's", () => {
  const third = cases["fails three times"].rows.findIndex((r) => r.review?.to_person) + 1;
  assert.equal(third, 3);
  assert.deepEqual([REVIEW_CAP, LIMITS.rounds], [third, third]);
  const loop = skill("loop/SKILL.md");
  assert.match(loop, /The cap is \*\*3 failed reviews\*\* by default, so at most two fix rounds; `--max-rounds N` makes it N, and more than 3 is for a batch somebody watches\./);
  says("What follows", "Logbook hands the log to a person after three failed reviews in a row, counted from its last send back");
  for (const file of ["loop/SKILL.md", "build/SKILL.md", "autopilot/SKILL.md", "autopilot/references/waiting.md", "autopilot/references/plan-format.md", "autopilot/references/code-to-pull-request.md", "../README.md"]) assert.doesNotMatch(skill(file), /three fix rounds|3 fix rounds|four reviews|3-round cap/i, file);
});

test("one page says which form it is, and the others send there", () => {
  const HOW = "How a review is told, and who calls the run ready";
  assert.ok(form.includes(`\n## ${HOW}\n`));
  for (const name of ["review-report.md", "review-step.md"]) assert.ok(flat(form).includes(`(\`${name}\``) && existsSync(new URL(`../../../_shared/${name}`, import.meta.url)), name);
  for (const text of [page, step]) assert.ok(flat(text).includes(`only where \`run-session.md\` ("${HOW}") sends you here`));
  for (const file of ["loop/SKILL.md", "build/SKILL.md", "review/SKILL.md", "dispatch/SKILL.md", "autopilot/references/code-to-pull-request.md"]) {
    const text = skill(file);
    assert.ok(flat(text).includes(`"${HOW}"`), file);
    // none of them says a second time what a verdict's fields or a step's text are
    assert.doesNotMatch(text, /required_changes|Review round <n> of PR|opening `Review: `/, file);
    // nor sends anybody to the loop for what is not there any more
    assert.doesNotMatch(text, /(risks|criteria|verdict|stored list)[^.\n]*as the loop skill/, file);
  }
});

test("nothing calls a verdict proof, and a dispatched reviewer still reports nothing", () => {
  assert.match(flat(page), /What you send is your word about what a reviewer found\. Never call it proof\./);
  assert.match(flat(step), /What you send is your word about what a reviewer found: never call it proof\./);
  for (const text of [page, step]) assert.match(flat(text), /A dispatched reviewer reports nothing\./);
  assert.match(skill("loop/SKILL.md"), /What a reviewer said is your word about it, never proof that the work is right\./);
});
