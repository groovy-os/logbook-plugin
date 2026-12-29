// What this plugin's own builders and reviewers report, and what people can really do
// next. Two tables:
//   ENDINGS (endings.mjs)     every way a run can stand and end, in the skills' own words
//   recorded-ways.json        the same on a real Logbook: what a driver can read there,
//                             and what each button and each call answered
// For each of them: the project in memory stands the same way; the driver takes it for
// what it is; and every sentence it posts that asks somebody for something names
// something that Logbook takes in that very state.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENDINGS, PRESSES, nameOf, play, reviewText } from "./endings.mjs";
import { fakeProject } from "./fake-project.mjs";
import { calmly, command, said, state } from "./play.mjs";
import { LIMITS, TIMES, WAYS, failedReviews, standing } from "../project-rules.mjs";

const MIN = 60_000;
const { says, rows } = JSON.parse(readFileSync(new URL("./recorded-ways.json", import.meta.url), "utf8"));
const recorded = new Map(rows.map((r) => [r.name, r]));
const skill = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/**
 * One row on the project in memory, with its first builder at work: LOG-1 is the one,
 * LOG-2 waits for it. `after`: what happens after each thing that is reported.
 */
async function world(e, after = () => {}) {
  const p = fakeProject({ logs: [{ title: "List" }, { title: "Map", blocked_by: ["LOG-1"] }] });
  p.later(MIN);
  p.plansWait({ on: Boolean(e.plansWait) });
  p.go();
  const first = p.start();
  const press = (name, n, more = {}) => {
    if (name === "start") return p.start();
    if (name === "hold") return p.hold({ log: `LOG-${n}`, reason: more.code, message: more.message });
    const r = ["agent", "the driver, within the hour"].includes(name) ? drivers(p, name) : p.press(name.replace(" an hour later", ""), `LOG-${n}`, more);
    assert.ok(!r.error, `${nameOf(e)}: ${name}: ${JSON.stringify(r)}`);
    p.later(1000);
    return r;
  };
  await play(e, 1, { tool: async (name, args, who) => { const v = p.tool(name, args, who); p.later(1000); if (name === "report_run") await after(p); return v; }, later: (_n, minutes) => p.later(minutes * MIN), press }, first.session);
  p.later(1000);
  return p;
}
let keys = 0;
const drivers = (p, name) => {
  if (name !== "agent") {
    const { questions } = p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead" });
    if (questions?.open.length) p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead", withdraw: questions.open.map((q) => q.id) });
    p.later(70 * MIN);
  }
  return p.tool("update_project", { project: "PRJ-4", queue: { action: "send_back", log: "LOG-1", reason: "Show the empty page.", key: `k${(keys += 1)}` } });
};
const pressed = (p, name) => (["agent", "the driver, within the hour"].includes(name) ? drivers(p, name) : (name.endsWith(" an hour later") && p.later(70 * MIN), p.press(name.replace(" an hour later", ""), "LOG-1")));
/** How a log stands in the build's list, as the recording has it: status, place with its code, why it won't be merged, whether it waits for a person. */
const at = (p) => {
  const { build } = p.tool("get_project", { project: "PRJ-4" });
  const l = build.logs.find((x) => x.ref === "LOG-1");
  return [l.status, `${l.queue}${l.reason && l.queue === "held" ? ` ${l.reason.code}` : ""}`, build.wont_build?.find((x) => x.ref === "LOG-1")?.code ?? null, Boolean(l.waiting_on_person)];
};
/** Only a held place's code counts; a place that is over keeps an old one. */
const bare = ([status, queue, ...more]) => [status, queue.startsWith("held") ? queue : queue.split(" ")[0], ...more];

describe("the project in memory stands as a real one does, and answers the same", () => {
  test("both tables have the same rows", () => assert.deepEqual(rows.map((r) => r.name), ENDINGS.map(nameOf)));
  for (const e of ENDINGS) test(nameOf(e), async () => {
    const r = recorded.get(nameOf(e));
    const p = await world(e);
    assert.deepEqual(at(p), bare(r.at), "its place");
    const v = p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead" });
    const run = { state: v.state, round: v.round ?? 1, source: v.run.round?.source ?? null, summary: v.summary, open: (v.questions?.open ?? []).map((q) => q.id), waits: Boolean(v.waiting_on_person), plan: v.plan?.approval ?? null, stages: Object.fromEntries((v.plan?.stage_states ?? []).map((x) => [x.key, x.state ?? null])) };
    const { reviews: _, ...theirs } = r.run;
    assert.deepEqual(run, theirs, "its run");
    const people = p.tool("pull_item", { query: "LOG-1", session: "drv" }).others_on_run?.participants ?? [];
    const sort = (list) => list.map((x) => JSON.stringify(x)).sort();
    assert.deepEqual(sort(people.map((x) => [x.person, x.reported.role ?? null, Boolean(x.ended_at), x.reported.last_steps.map((s) => s.text)])), sort(r.people), "who is on it");
    assert.deepEqual(p.posts.filter((x) => x.by === "logbook" && x.log === "LOG-1").map((x) => x.text), r.lines, "Logbook's own lines");
    for (const name of PRESSES) {
      const q = await world(e);
      const answer = pressed(q, name);
      const [code, ...after] = r.presses[name];
      assert.equal(answer.error ? "no" : "ok", code === "ok" ? "ok" : "no", `${name}: ${JSON.stringify(answer)}, and Logbook said ${code}`);
      if (answer.error && ["agent", "the driver, within the hour"].includes(name)) assert.equal(answer.error, code, name);
      assert.deepEqual(at(q), bare(after), `after ${name}`);
    }
  });
});

// ---------------------------------------------------------------------------

/** What a driver makes of each word of the table: what it asks about, or what it told, or that it waits. */
const MAKES = { running: "wait", review: "wait", question: "judge question", stuck: "judge stuck", need: "need", left: "left", aside: "aside", out: "wait" };

/** One command, long enough to see that this Mac is awake; what it made of the log. */
async function look(p, o = {}) {
  const r = await command(p, { session: "s1", minutes: 7, ...o });
  const made = state(p)?.decisions.filter((d) => d.log === "LOG-1" && d.done).map((d) => d.kind) ?? [];
  return { r, now: r.do === "judge" ? `judge ${r.item.kind}` : (made.at(-1) ?? (r.do === "end" && r.why === "built" ? "wait" : r.do)) };
}

describe("the driver takes each for what it is", () => {
  for (const e of ENDINGS) test(`${nameOf(e)}: ${e.waits ? "it waits for whoever is at work" : e.stands}`, async () => {
    // it looks every three minutes, so it is there for each review
    const p = await world(e, (q) => command(q, { session: "s1", minutes: 0 }));
    const { r, now } = await look(p);
    assert.equal(now, e.waits ? "wait" : MAKES[e.stands], said(p).join("\n"));
    assert.equal(failedReviews(state(p), "LOG-1"), e.failed, `reviews that asked for changes: ${JSON.stringify(state(p).reviews)}`);
    const l = r.driver.w.build.logs.find((x) => x.ref === "LOG-1");
    if (["left", "aside", "running", "review"].includes(e.stands)) assert.equal(standing(r.driver.w, r.driver.st, l).is, e.stands);
    assert.equal(p.log("LOG-1").status === "stuck", e.stands === "aside" || e.does.some((d) => d.status === "stuck"), "only what is set aside is marked stuck");
    // one that comes when all is over has missed some words: it counts none that it hasn't read
    const late = await world(e);
    await look(late);
    assert.ok(failedReviews(state(late), "LOG-1") <= e.failed);
    // seen again by the next command, which knows nothing of the first: it says no more
    const before = said(p).length;
    await look(p);
    assert.equal(said(p).length, before, said(p).join("\n"));
  });
});

// ---------------------------------------------------------------------------
// Every sentence that asks somebody for something

/** A post asks for something where one of these words stands. What it asks for has to be one of WAYS, or Logbook's own words. */
const ASKS = /\b(send(ing)? it back|take it out|resume|start it anyway|approve|press|add it to the)\b/i;
const phrases = Object.entries(WAYS);
/** Logbook's own sentences name the button themselves. */
const LOGBOOKS = { "Start it anyway": "start anyway", "resume it": "resume", "Resume it": "resume" };

/** For one post in one state: each thing it asks for did work there. */
function holds(text, row) {
  let rest = text;
  const named = [];
  for (const [, [press, words]] of phrases) if (text.includes(words)) (named.push(press), (rest = rest.replace(words, "")));
  for (const [words, press] of Object.entries(LOGBOOKS)) if (rest.includes(words)) named.push(press);
  for (const own of Object.values(says)) rest = rest.replace(own, "");
  rest = rest.replace(/Its builder's (last )?words: "[^"]*"/g, "");
  assert.doesNotMatch(rest, ASKS, `it asks for something that isn't in WAYS: ${text}`);
  for (const press of named) {
    const [code, , queue, wont, waits] = row.presses[press];
    assert.equal(code, "ok", `"${press}" is asked for, and Logbook said ${code}: ${text}`);
    // it isn't enough that nothing was refused: the log has to move
    const moved = { merge: () => queue.startsWith("done") || queue.startsWith("removed"), answer: () => !waits, approve: () => !waits }[press] ?? (() => queue === "waiting" && !wont);
    assert.ok(moved(), `"${press}" was taken, and changed nothing (${queue}): ${text}`);
  }
  return named;
}

describe("no post asks for something Logbook refuses there", () => {
  const used = new Set();
  const answers = {
    "once more": calmly(),
    "set aside": calmly({ stuck: () => ({ verdict: "aside", why: "The mail service's key is missing, and only a person can put it into the settings." }) }),
  };
  for (const e of ENDINGS) for (const [how, answer] of Object.entries(answers)) test(`${nameOf(e)}, ${how}`, async () => {
    const p = await world(e);
    // as far as something is told about the log as it stands; what comes after a send back stands in another row
    let r = (await look(p)).r;
    for (let i = 0; i < 4 && r.do === "judge" && !(how === "once more" && r.item.kind === "stuck"); i++) r = await command(p, { session: "s1", minutes: 0, about: r.item.about ?? r.item.id, given: answer(r.item) });
    if (!["once more"].includes(how)) assert.ok(r.do !== "judge", `asked again: ${JSON.stringify(r.item?.id)}`);
    for (const text of said(p)) for (const press of holds(text, recorded.get(nameOf(e)))) used.add(press);
    // and after half an hour in which nothing moves, what it waits for
    const [moment] = [p.clock.now];
    while (p.clock.now < moment + TIMES.still + 10 * MIN && r.do === "wait") r = await command(p, { session: "s1" });
    for (const text of said(p).filter((t) => t.startsWith("Nothing of "))) for (const press of holds(text, recorded.get(nameOf(e)))) used.add(press);
  });
  test("each of them was asked for at least once", () => assert.deepEqual(phrases.map(([, [press]]) => press).filter((x) => !used.has(x)), []));
  test("what the reviewer found: Logbook sends no run back that isn't ready, and no post says so", () => {
    const refused = rows.filter((r) => r.presses["send back"][0] === "not_ready_for_review").map((r) => r.name);
    assert.ok(refused.length > 20 && says["not_ready_for_review, asked by a person"].startsWith("Only a run that is ready for review can be sent back."));
    assert.ok(phrases.every(([, [press]]) => press !== "send back"));
  });
});

describe("a person writes what should be different, as the post says, and the log is built again", () => {
  let tried = 0;
  for (const e of ENDINGS.filter((x) => ["stuck", "aside", "left", "question"].includes(x.stands) && !x.waits)) test(nameOf(e), async () => {
    const p = await world(e);
    const answer = calmly({
      stuck: () => ({ verdict: "aside", why: "Only a person can say which page it belongs on." }),
      post: () => ({ verdict: "follow", why: "They say what is missing.", reply: "It is built again, with that.", do: [{ release: "LOG-1" }, { brief: "LOG-1", add: "Show the empty page." }] }),
    });
    const go = async (until) => {
      for (let r = await command(p, { session: "s1", minutes: 7 }); r.do !== "end" && p.clock.now < until; ) r = await command(p, { session: "s1", ...(r.do === "judge" && { about: r.item.about ?? r.item.id, given: answer(r.item) }) });
    };
    await go(p.clock.now + 5 * MIN);
    if (!said(p).some((t) => t.includes(WAYS.write[1]))) return; // no agent may send it back: the post says what a person can press, which the table above holds
    tried += 1;
    p.post({ body: "Show the empty page.", who: "ana" });
    await go(p.clock.now + 90 * MIN);
    const l = p.log("LOG-1");
    assert.equal(l.queue.state, "waiting", said(p).join("\n"));
    assert.match(l.description, /Show the empty page\./);
    assert.equal(said(p).filter((t) => t.startsWith("To Ana: It is built again")).length, 1, "told once, however long Logbook takes");
    assert.equal(p.build.actions.filter((a) => a.action === "send_back" && a.reason.startsWith("Asked for in the project by Ana")).length, 1);
    // and it starts anew: what failed before doesn't count any more
    assert.equal(failedReviews(state(p), "LOG-1"), 0);
  });
  test("most of them can be taken up again like that", () => assert.ok(tried >= 14, `${tried}`));
});

// ---------------------------------------------------------------------------

describe("the table's words are the skills' words", () => {
  const loop = skill("loop/SKILL.md");
  test("a review's step", () => {
    const [, changes, ready] = /`(Review round <n> of PR #<PR number>: CHANGES REQUESTED,[^`]*)`[^]*?`(Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW,[^`]*)`/.exec(loop) ?? [];
    assert.ok(changes && ready, "the fixed texts stand in the loop's page");
    const like = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/<n>|<PR number>|<k>/g, "\\d+").replace("blocking findings", "blocking findings?").replace(/<[^>]*>/g, ".+")}$`);
    assert.match(reviewText(1, "changes"), like(changes));
    assert.match(reviewText(4, "ready"), like(ready));
  });
  test("giving up at the cap", () => assert.match(loop, /`Stuck at the fix-round cap after <n> rounds on PR #<PR number>: <the recurring objection>` \| `waiting_on_person`/));
  test("autopilot: its stages, its last report, and what it stops with", async () => {
    const { FIX_ROUND_CAP, STAGES } = await import("../../../autopilot/scripts/autopilot-rules.mjs");
    assert.deepEqual(ENDINGS.find((e) => e.name === "at work").does[0].plan, [...STAGES]);
    assert.equal(FIX_ROUND_CAP, LIMITS.rounds, "a fourth review is the last of a run, and the third that fails ends it here");
    const page = skill("autopilot/SKILL.md");
    assert.match(page, /the stage you are in `failed` \(none while a plan waits\), `state: "waiting_on_person"`, and the same words as a step `note`/);
    assert.match(skill("autopilot/references/code-to-pull-request.md"), /One last report: `summary`,[^]*`package` done, that `state`, `session_ended/);
  });
});
